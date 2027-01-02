/**
 * @fileoverview `oajournals_check_journals` as a client meets it: what it
 * accepts, what each kind of entry is told, what it says when sources fail, and
 * the same data on both surfaces. Only the network and the clock are faked.
 * @module tests/mcp-server/tools/check-journals.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkJournalsTool } from '@/mcp-server/tools/definitions/check-journals.tool.js';
import { createHistoricalJournalsArchive } from '@/services/files/historical-journals.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import {
  FIRST,
  FOURTH,
  issnOf,
  listedJournal,
  type OwnRows,
  readLookup,
  refused,
  SECOND,
  serveSources,
  THIRD,
  UNKNOWN,
} from '../../fixtures/check/sources.js';
import { RATE_LIMIT_RECOVERY, UPSTREAM_RECOVERY } from '../../fixtures/texts.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { capturedError, type RawRecord } from '../../helpers/fixtures.js';
import { readBack, statesNumber } from '../../helpers/markdown.js';
import { textOf } from '../../helpers/tool-call.js';
import { hang, useUpstream } from '../../helpers/upstream.js';
import { type Endpoint, htmlAnswer } from '../../services/files/support.js';

/** Its check digit is wrong. */
const MISTYPED = '0000-0018';

const clock = useFakeClock();
const upstream = useUpstream();
beforeEach(() => initServices({ leastJournals: 1, now: clock.now }));
afterEach(() => disposeServices());

const serve = (rows?: OwnRows) => serveSources(upstream, rows);

type Report = z.infer<typeof checkJournalsTool.output> & {
  notice?: string;
  processed: number;
  submitted: number;
};

interface Failure {
  code: number;
  data?: { reason?: string; recovery?: { hint: string }; retryable?: boolean; retryAfter?: number };
  message: string;
}

async function call(input: Record<string, unknown>, signal?: AbortSignal) {
  // The input is typed as the schema reads it, and callers send what they like.
  const sent = input as z.input<typeof checkJournalsTool.input>;
  const result = await clock.settle(
    runToolContract(checkJournalsTool, sent, signal ? { context: { signal } } : {}),
  );
  return {
    isError: result.isError === true,
    structured: result.structuredContent,
    text: textOf(result, '\n'),
  };
}

/** The report of a call that succeeds, once both of its surfaces are seen to agree. */
async function check(journals: unknown, detail?: 'full' | 'summary'): Promise<Report> {
  const { isError, structured, text } = await call({ journals, ...(detail && { detail }) });
  if (isError) throw new Error(text);
  const report = structured as unknown as Report;
  expect(missingFromText(report, text)).toEqual([]);
  return report;
}

async function checkOne(entry: unknown, detail?: 'full' | 'summary') {
  const { results } = await check([entry], detail);
  const [result] = results;
  if (!result) throw new Error('The entry was deferred.');
  return result;
}

/** The failure of a call, once its text is seen to hold what the client needs. */
async function failure(input: Record<string, unknown>, signal?: AbortSignal): Promise<Failure> {
  const { isError, structured, text } = await call(input, signal);
  if (!isError) throw new Error('The call succeeded.');
  const { error } = structured as unknown as { error: Failure };
  expect(readBack(text)).toContain(error.message);
  if (error.data?.reason) expect(text).toContain(error.data.reason);
  if (error.data?.recovery) expect(readBack(text)).toContain(error.data.recovery.hint);
  return error;
}

/** Every value in an object, under its path. `[]` stands for any place in a list. */
function leavesOf(value: unknown, path: string): [path: string, value: unknown][] {
  if (Array.isArray(value)) return value.flatMap((item) => leavesOf(item, `${path}[]`));
  if (typeof value !== 'object' || value === null) return [[path, value]];
  return Object.entries(value).flatMap(([key, held]) => leavesOf(held, `${path}.${key}`));
}

/** The words that stand for a yes or no, by where it is in a result. */
const FLAGS: Readonly<Record<string, (word: 'no' | 'yes') => string>> = {
  'result.candidates[].listed_now': (word) => `listed now: ${word}`,
  'result.journal.author_keeps_copyright': (word) => `Authors keep copyright:** ${word}`,
  'result.journal.fees.apc': (word) => `APC ${word}`,
  'result.journal.fees.other_charges': (word) => `other charges ${word}`,
  'result.journal.fees.waiver': (word) => `waiver policy ${word}`,
  'result.journal.policy.has_deposit_policy': (word) => `Deposit policy:** ${word}`,
  'result.journal.policy.license_in_articles': (word) => `License in articles:** ${word}`,
  'result.journal.policy.plagiarism_screening': (word) => `Plagiarism screening:** ${word}`,
  'result.journal.policy.uses_persistent_identifiers': (word) =>
    `Uses persistent identifiers:** ${word}`,
  'result.journal.preserved': (word) => `Preserved:** ${word}`,
  'result.title_matches': (word) => `Title matches:** ${word}`,
};

/** What `structuredContent` holds and the text does not, each value looked for where it belongs. */
function missingFromText(report: Report, text: string): string[] {
  const [head = '', ...rest] = text.split(/^### /m).map(readBack);
  const part = (heading: string) => rest.find((section) => section.startsWith(heading)) ?? '';
  const missing: string[] = [];
  const look = (section: string, path: string, value: unknown) => {
    const flag = FLAGS[path];
    const wanted = typeof value === 'boolean' ? flag?.(value ? 'yes' : 'no') : String(value);
    const found =
      wanted !== undefined &&
      (typeof value === 'number' ? statesNumber(section, value) : section.includes(wanted));
    if (!found) missing.push(`${path}: ${value}`);
  };

  for (const { input_index, ...result } of report.results) {
    const section = part(`Input ${input_index}: ${result.status}`);
    for (const [path, value] of leavesOf(result, 'result')) look(section, path, value);
  }
  for (const { input, input_index, reason } of report.deferred) {
    const line = part('Not processed')
      .split('\n')
      .find((item) => item.includes(`Input ${input_index}:`));
    for (const [path, value] of leavesOf({ input, reason }, 'deferred')) {
      look(line ?? '', path, value);
    }
  }
  for (const { checked, ...source } of report.sources) {
    const line = part('Sources')
      .split('\n')
      .find((item) => item.includes(source.name));
    for (const [path, value] of leavesOf(source, 'source')) look(line ?? '', path, value);
    if (line?.includes('could not be read') === checked) missing.push(`${source.name}: ${checked}`);
  }
  for (const [status, count] of Object.entries(report.counts)) {
    look(head, `counts.${status}`, `${status} ${count}`);
  }
  const whole = readBack(text);
  look(whole, 'submitted', `Submitted:** ${report.submitted}`);
  look(whole, 'processed', `Processed:** ${report.processed}`);
  if (report.notice) look(whole, 'notice', report.notice);
  return missing;
}

const ANNALS = 'Placeholder Annals';
const LETTERS = 'Placeholder Letters';
const REVIEWS = 'Placeholder Reviews';

/** Seventy entries of four ISSNs each, more than one request holds. None is on record. */
const strangers = Array.from({ length: 70 }, (_, entry) => ({
  issns: [0, 1, 2, 3].map((i) => issnOf(1_000 + entry * 4 + i)),
}));

describe('what an entry can look like', () => {
  it.each<readonly [string, unknown, readonly { issns?: string[]; title?: string }[]]>([
    ['a bare ISSN', [FIRST], [{ issns: [FIRST] }]],
    ['a bare title', [ANNALS], [{ title: ANNALS }]],
    [
      'a bare title that holds a comma',
      ['Placeholders, Annals of'],
      [{ title: 'Placeholders, Annals of' }],
    ],
    ['a bare pair of ISSNs', [`${FIRST}, ${SECOND}`], [{ issns: [FIRST, SECOND] }]],
    ['a bare ISSN with a wrong check digit', [MISTYPED], [{ issns: [MISTYPED] }]],
    ['a lone string', ANNALS, [{ title: ANNALS }]],
    ['a lone ISSN', FIRST, [{ issns: [FIRST] }]],
    ['a lone entry', { issns: [FIRST], title: ANNALS }, [{ issns: [FIRST], title: ANNALS }]],
    [
      'an entry written as JSON text',
      [JSON.stringify({ issns: [FIRST], title: ANNALS })],
      [{ issns: [FIRST], title: ANNALS }],
    ],
    [
      'the whole list written as JSON text',
      JSON.stringify([{ issns: [FIRST] }, ANNALS]),
      [{ issns: [FIRST] }, { title: ANNALS }],
    ],
    ['issn for issns', [{ issn: FIRST, title: ANNALS }], [{ issns: [FIRST], title: ANNALS }]],
    ['issn with a list', [{ issn: [FIRST, SECOND] }], [{ issns: [FIRST, SECOND] }]],
    ['issns as one string', [{ issns: `${FIRST},${SECOND}` }], [{ issns: [FIRST, SECOND] }]],
    [
      "an ISSN's own address, slashes and all",
      [`https://portal.issn.org/resource/ISSN/${FIRST}`],
      [{ issns: [`https://portal.issn.org/resource/ISSN/${FIRST}`] }],
    ],
    [
      'a bare title that holds a slash and an ISSN',
      [`${ANNALS} / ${FIRST}`],
      [{ title: `${ANNALS} / ${FIRST}` }],
    ],
    ['a blank title', [{ issns: [FIRST], title: '  ' }], [{ issns: [FIRST] }]],
    ['blank ISSNs', [{ issns: ['', ' '], title: ANNALS }], [{ title: ANNALS }]],
    ['entries of every kind', [FIRST, { title: ANNALS }], [{ issns: [FIRST] }, { title: ANNALS }]],
  ])('%s', async (_kind, journals, inputs) => {
    serve();
    const { results, submitted } = await check(journals);
    expect(results.map(({ input }) => input)).toEqual(inputs);
    expect(submitted).toBe(inputs.length);
  });

  it.each([' / ', '/', '; ', ' | ', ' '])('two ISSNs with %j between them', async (between) => {
    serve();
    const pair = `${FIRST}${between}${SECOND}`;
    const { results } = await check([pair, { issns: [pair] }]);
    expect(results.map(({ input }) => input)).toEqual([
      { issns: [FIRST, SECOND] },
      { issns: [FIRST, SECOND] },
    ]);
  });

  it.each([
    'ISSN 0000-006X',
    'eISSN: 0000-006x',
    '0000006X',
    ' 0000-006x ',
    '0000–006X',
    '0000—006x',
  ])('an ISSN written as %j', async (written) => {
    serve({ listed: [listedJournal(ANNALS, { eissn: '0000-006X' })] });
    expect(await checkOne({ issns: [written] })).toMatchObject({
      matched_by: 'issn',
      status: 'listed',
    });
  });

  it.each<readonly [string, Record<string, unknown>, RegExp]>([
    ['a misspelled key', { journals: [{ issns: [FIRST], tilte: ANNALS }] }, /tilte/],
    ['both issn and issns', { journals: [{ issn: FIRST, issns: [SECOND] }] }, /issn/],
    [
      'five ISSNs',
      { journals: [{ issns: [FIRST, SECOND, THIRD, FOURTH, UNKNOWN] }] },
      /journals.*issns/,
    ],
    ['a title of 501 characters', { journals: ['x'.repeat(501)] }, /journals.*title/],
    ['no entries', { journals: [] }, /journals/],
    ['a blank instead of entries', { journals: ' ' }, /journals/],
    ['nothing at all', {}, /journals/],
    ['1,001 entries', { journals: Array(1_001).fill(FIRST) }, /journals/],
    ['an unknown detail', { detail: 'everything', journals: [FIRST] }, /detail/],
  ])('is not %s', async (_what, input, named) => {
    serve();
    const { code, message } = await failure(input);
    expect(code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(message).toMatch(named);
    expect(upstream.calls).toHaveLength(0);
  });

  it('has room for four ISSNs and a title of 500 characters', async () => {
    serve();
    const entry = { issns: [FIRST, SECOND, THIRD, FOURTH], title: 'x'.repeat(500) };
    expect((await checkOne(entry)).input).toEqual(entry);
  });
});

describe('what an entry is told', () => {
  it('listed under its print ISSN, with a withdrawal and a false claim under the other', async () => {
    serve({
      claims: [[ANNALS, SECOND]],
      listed: [listedJournal(ANNALS, { eissn: SECOND, pissn: FIRST })],
      withdrawn: [[ANNALS, SECOND, '3-May-2020', 'Ceased publishing']],
    });
    const { counts, notice, results } = await check([{ issns: [FIRST] }]);
    expect(results).toMatchObject([
      {
        false_claim: { matched_by: 'issn', title: ANNALS },
        guidance:
          "Listed now. DOAJ's log also records a past withdrawal, kept in withdrawals with its date and reason. DOAJ's false-claims list includes past claims. This journal is listed now.",
        journal: { issns: { electronic: SECOND, print: FIRST }, title: ANNALS },
        matched_by: 'issn',
        status: 'listed',
        withdrawals: [{ date: '2020-05-03', issns: [SECOND], reason: 'Ceased publishing' }],
      },
    ]);
    expect(results[0]).not.toHaveProperty('unmatched_issns');
    expect(results[0]).not.toHaveProperty('title_matches');
    expect(counts).toEqual({
      ambiguous: 0,
      continued: 0,
      invalid_input: 0,
      listed: 1,
      not_listed: 0,
      removed_no_reason: 0,
      title_unmatched: 0,
      undetermined: 0,
      withdrawn: 0,
    });
    expect(notice).toBeUndefined();
  });

  it('listed, by its title alone', async () => {
    serve({
      journalFile: [{ 'Journal ISSN (print version)': FIRST, 'Journal title': ANNALS }],
      listed: [listedJournal(ANNALS, { pissn: FIRST })],
    });
    expect(await checkOne('the placeholder ANNALS')).toMatchObject({
      guidance: 'Matched by title only. Pass an ISSN to confirm this is the journal you mean.',
      journal: { title: ANNALS },
      matched_by: 'title',
      status: 'listed',
      title_matches: true,
    });
  });

  it('continued by one journal, or by several', async () => {
    serve({
      listed: [
        listedJournal(ANNALS, { eissn: FIRST, replaces: [THIRD, FOURTH] }),
        listedJournal(LETTERS, { eissn: SECOND, replaces: [FOURTH] }),
      ],
    });
    const { counts, results } = await check([THIRD, FOURTH]);
    const guidance =
      'The journal given is not listed itself. A listed journal records it as a predecessor: journal holds that successor, or candidates when there are several.';
    expect(results).toMatchObject([
      {
        guidance,
        journal: { title: ANNALS },
        matched_by: 'predecessor_issn',
        status: 'continued',
      },
      { guidance, matched_by: 'predecessor_issn', status: 'continued' },
    ]);
    expect(results[0]).not.toHaveProperty('candidates');
    expect(results[1]).not.toHaveProperty('journal');
    expect(results[1]?.candidates?.map(({ title }) => title).toSorted()).toEqual([ANNALS, LETTERS]);
    expect(counts.continued).toBe(2);
  });

  it('withdrawn, with the date and the reason', async () => {
    serve({
      added: [[ANNALS, FIRST, '3-May-2015']],
      withdrawn: [[ANNALS, FIRST, '4-May-2025', 'Website URL no longer works']],
    });
    expect(await checkOne({ issns: [FIRST], title: ANNALS })).toMatchObject({
      added_on: '2015-05-03',
      guidance:
        'Read the reason before drawing a conclusion: some concern publishing practice, others a closed journal, a dead website, or a missed reapplication deadline.',
      matched_by: 'issn',
      status: 'withdrawn',
      withdrawals: [{ date: '2025-05-04', reason: 'Website URL no longer works' }],
    });
  });

  it('listed, under an ISSN that disagrees with the title given', async () => {
    serve({
      journalFile: [{ 'Journal ISSN (print version)': SECOND, 'Journal title': LETTERS }],
      listed: [listedJournal(ANNALS, { pissn: FIRST }), listedJournal(LETTERS, { pissn: SECOND })],
    });
    expect(await checkOne({ issns: [FIRST], title: LETTERS })).toMatchObject({
      candidates: [{ issns: [SECOND], listed_now: true, title: LETTERS }],
      guidance:
        'DOAJ lists this journal under a different title from the one given. Check that it is the journal you mean.',
      journal: { title: ANNALS },
      matched_by: 'issn',
      status: 'listed',
      title_matches: false,
    });
  });

  it('needs a closer look, when only its title is listed', async () => {
    serve({
      journalFile: [{ 'Journal ISSN (print version)': SECOND, 'Journal title': LETTERS }],
      listed: [listedJournal(LETTERS, { pissn: SECOND })],
    });
    const result = await checkOne({ issns: [UNKNOWN], title: LETTERS });
    expect(result).toMatchObject({
      candidates: [{ issns: [SECOND], title: LETTERS }],
      status: 'ambiguous',
    });
    expect(result).not.toHaveProperty('journal');
    expect(result).not.toHaveProperty('matched_by');
  });

  it('unmatched, with every journal of the title that a longer one stands for', async () => {
    serve({
      journalFile: [
        {
          'Added on Date': '2021-08-16T00:00:00Z',
          'Journal ISSN (print version)': FIRST,
          'Journal title': ANNALS,
          'Journal URL': 'https://annals.example/',
          Publisher: 'Placeholder Press',
        },
      ],
      withdrawn: [[ANNALS, SECOND, '1-February-2023', 'Ceased publishing']],
    });
    const { counts, results } = await check(['Placeholder Annals (Basel, Switzerland)', LETTERS]);
    expect(results).toEqual([
      {
        candidates: [
          {
            added_on: '2021-08-16',
            homepage: 'https://annals.example/',
            issns: [FIRST],
            listed_now: false,
            publisher: 'Placeholder Press',
            title: ANNALS,
          },
          { issns: [SECOND], listed_now: false, title: ANNALS, withdrawn_on: '2023-02-01' },
        ],
        candidates_total: 1,
        guidance:
          'No journal in DOAJ\'s records has exactly this title; abbreviated titles are only suggested as candidates, not treated as exact matches. Call oajournals_check_journals with the ISSN or the full title. No title on record holds every word given, so candidates come from a shorter form of the title, or one that differs only in small words such as "of" and "in". Compare publisher, ISSNs, and homepage before taking one for the journal you mean: unrelated journals share short titles.',
        input: { title: 'Placeholder Annals (Basel, Switzerland)' },
        input_index: 0,
        status: 'title_unmatched',
      },
      {
        candidates_total: 0,
        guidance:
          "No journal in DOAJ's records has exactly this title; abbreviated titles are only suggested as candidates, not treated as exact matches. Call oajournals_check_journals with the ISSN or the full title.",
        input: { title: LETTERS },
        input_index: 1,
        status: 'title_unmatched',
      },
    ]);
    expect(counts).toMatchObject({ title_unmatched: 2 });
  });

  it('the same for each time it is given, from one lookup', async () => {
    const { asked } = serve({ listed: [listedJournal(ANNALS, { pissn: FIRST })] });
    const { counts, processed, results, submitted } = await check([
      FIRST,
      { issns: [FIRST] },
      '00000019',
      UNKNOWN,
      UNKNOWN,
    ]);
    expect(asked('issns')).toEqual([[FIRST, UNKNOWN]]);
    expect(asked('predecessors')).toEqual([[UNKNOWN]]);
    expect(results.map(({ input_index, status }) => [input_index, status])).toEqual([
      [0, 'listed'],
      [1, 'listed'],
      [2, 'listed'],
      [3, 'not_listed'],
      [4, 'not_listed'],
    ]);
    expect(counts).toMatchObject({ listed: 3, not_listed: 2 });
    expect({ processed, submitted }).toEqual({ processed: 5, submitted: 5 });
  });

  it('answered on its valid ISSN, with the others named', async () => {
    serve({ listed: [listedJournal(ANNALS, { pissn: FIRST })] });
    expect(await checkOne({ issns: [MISTYPED, FIRST, 'n/a', UNKNOWN] })).toMatchObject({
      invalid_issns: [MISTYPED, 'n/a'],
      status: 'listed',
      unmatched_issns: [UNKNOWN],
    });
  });

  it('answered on its title, when no ISSN is valid', async () => {
    serve({ withdrawn: [[ANNALS, FIRST, '4-May-2025', 'Ceased publishing']] });
    expect(await checkOne({ issns: [MISTYPED], title: ANNALS })).toMatchObject({
      invalid_issns: [MISTYPED],
      matched_by: 'title',
      status: 'withdrawn',
    });
  });

  it('invalid, when there is nothing to go by, and in its own place', async () => {
    serve();
    const { counts, results } = await check([UNKNOWN, '', {}, { issns: [MISTYPED] }]);
    const guidance =
      'Give a title, or an ISSN of eight characters whose last is a valid check digit.';
    expect(results.slice(1)).toEqual([
      { guidance, input: {}, input_index: 1, status: 'invalid_input' },
      { guidance, input: {}, input_index: 2, status: 'invalid_input' },
      {
        guidance,
        input: { issns: [MISTYPED] },
        input_index: 3,
        invalid_issns: [MISTYPED],
        status: 'invalid_input',
      },
    ]);
    expect(counts).toMatchObject({ invalid_input: 3, not_listed: 1 });
  });
});

/** A record with a value in every field a result can show. Some hold what Markdown would act on. */
const COMPLETE: RawRecord = {
  ...listedJournal(
    'Placeholder *Annals* [new series]',
    {
      alternative_title: 'Annali_di_Prova\nSerie <nuova> & altro',
      apc: {
        has_apc: true,
        max: [
          { currency: 'USD', price: 1234.5 },
          { currency: 'IDR', price: 2_500_000 },
        ],
        url: 'https://example.org/apc?a=1&b=2',
      },
      article: { license_display: ['Embed'] },
      copyright: { author_retains: false, url: 'https://example.org/copyright' },
      deposit_policy: {
        has_policy: true,
        service: ['Open Policy Finder'],
        url: 'https://example.org/deposit',
      },
      discontinued_date: '2026-10-09',
      editorial: {
        board_url: 'https://example.org/board',
        review_process: ['Double anonymous peer review', 'Open peer review'],
        review_url: 'https://example.org/review',
      },
      eissn: SECOND,
      institution: { country: 'NO', name: 'Placeholder Institute' },
      is_replaced_by: ['0000-0078'],
      keywords: ['placeholders', 'specimens'],
      labels: ['s2o'],
      language: ['EN', 'PT'],
      license: [{ type: 'CC BY' }, { type: 'CC BY-NC' }],
      oa_start: 2009,
      other_charges: { has_other_charges: true, url: 'https://example.org/charges' },
      pid_scheme: { has_pid_scheme: true, scheme: ['DOI', 'ARK'] },
      pissn: FIRST,
      plagiarism: { detection: true, url: 'https://example.org/plagiarism' },
      preservation: {
        has_preservation: true,
        national_library: ['National Library of Nowhere'],
        service: ['CLOCKSS', 'Portico'],
        url: 'https://example.org/preservation',
      },
      publication_time_weeks: 17,
      publisher: { country: 'SE', name: 'Placeholder | Press' },
      ref: {
        aims_scope: 'https://example.org/aims',
        author_instructions: 'https://example.org/authors',
        journal: 'https://example.org/',
        license_terms: 'https://example.org/license',
        oa_statement: 'https://example.org/open-access',
      },
      replaces: ['0000-0086'],
      subject: [{ term: 'Botany' }, { term: 'Zoology' }],
      waiver: { has_waiver: false, url: 'https://example.org/waiver' },
    },
    '2018-07-06T05:04:03Z',
  ),
  admin: { last_full_review: '2024-03-02' },
};

const COMPLETE_IN_FILE = {
  'Journal ISSN (print version)': FIRST,
  'Journal title': 'Placeholder *Annals* [new series]',
  'Last updated Date': '2025-09-08T07:06:05Z',
  'Most Recent Article Added': '2026-10-11T12:13:14Z',
  'Number of Article Records': '321',
  'URL in DOAJ': `https://doaj.org/toc/${COMPLETE.id}`,
};

describe('the full detail', () => {
  it('adds the policies, with article counts and the last edit from the journal file', async () => {
    serve({ journalFile: [COMPLETE_IN_FILE], listed: [COMPLETE] });
    const { journal } = await checkOne(FIRST, 'full');
    expect(journal?.policy).toMatchObject({
      article_records: { count: 321, latest_added: '2026-10-11', snapshot_date: '2026-11-21' },
      labels: ['s2o'],
      open_access_since: 2009,
      record_updated: { date: '2025-09-08', snapshot_date: '2026-11-21' },
      urls: { author_instructions: 'https://example.org/authors' },
    });
  });

  it('leaves out what the journal file would add when it does not hold the journal', async () => {
    serve({ listed: [COMPLETE] });
    const { journal } = await checkOne(FIRST, 'full');
    expect(journal?.policy?.open_access_since).toBe(2009);
    expect(journal?.policy).not.toHaveProperty('article_records');
    expect(journal?.policy).not.toHaveProperty('record_updated');
  });

  it('dates the last edit of a record that has no review date', async () => {
    serve();
    const { journal } = await checkOne('1932-6203', 'full');
    expect(journal).toMatchObject({
      added_on: '2007-03-30',
      policy: { record_updated: { date: '2026-02-24', snapshot_date: '2026-11-21' } },
      title: 'PLoS ONE',
    });
    expect(journal).not.toHaveProperty('last_full_review');
  });

  it('is asked for, and a blank asks for the summary', async () => {
    serve({ listed: [COMPLETE] });
    expect((await checkOne(FIRST)).journal).not.toHaveProperty('policy');
    const { structured } = await call({ detail: '', journals: [FIRST] });
    expect(structured).toMatchObject({ results: [{ journal: { title: COMPLETE.bibjson.title } }] });
    expect(JSON.stringify(structured)).not.toContain('open_access_since');
  });
});

describe('a value the record lacks', () => {
  it('is absent, and never a no or a zero', async () => {
    serve({ listed: [listedJournal(ANNALS, { pissn: FIRST })] });
    const { structured, text } = await call({ detail: 'full', journals: [FIRST] });
    const [result] = (structured as unknown as Report).results;
    expect(result?.journal).toMatchObject({
      fees: { apc_prices: [] },
      issns: { print: FIRST },
      policy: { keywords: [], urls: {} },
      title: ANNALS,
    });
    const absent = ['publisher', 'country', 'preserved', 'author_keeps_copyright', 'homepage'];
    for (const field of absent) expect(result?.journal).not.toHaveProperty(field);
    expect(result?.journal?.fees).toEqual({ apc_prices: [] });
    for (const label of [
      'Publisher',
      'Preserved',
      'Plagiarism screening',
      'Article records',
      'Record last edited',
    ]) {
      expect(text).toContain(`${label}:** not recorded`);
    }
    expect(text).toContain(
      'APC not recorded; other charges not recorded; waiver policy not recorded',
    );
  });

  it('distinguishes recorded false policy booleans (none) from unrecorded sparse fields in detail full (#50)', async () => {
    const recordedFalse = listedJournal('Revista de Educación', {
      article: { license_display: ['No'] },
      deposit_policy: { has_policy: false },
      eissn: '1699-7778',
      pid_scheme: { has_pid_scheme: false },
      preservation: { has_preservation: false },
    });
    const sparse = listedJournal('Sparse Policy Journal', { pissn: FIRST });
    serve({ listed: [recordedFalse, sparse] });

    const { isError, structured, text } = await call({
      detail: 'full',
      journals: ['1699-7778', FIRST],
    });
    expect(isError).toBe(false);
    const report = structured as unknown as Report;
    expect(missingFromText(report, text)).toEqual([]);

    expect(report.results[0]?.journal).toMatchObject({
      preserved: false,
      policy: {
        has_deposit_policy: false,
        license_in_articles: false,
        uses_persistent_identifiers: false,
      },
    });
    const [firstSection = '', secondSection = ''] = text.split(/^### Input 1:/m);
    expect(firstSection).toContain('Preserved:** no');
    expect(firstSection).toContain('Preservation services:** none');
    expect(firstSection).toContain('National libraries:** none');
    expect(firstSection).toContain('Deposit policy:** no');
    expect(firstSection).toContain('Deposit policy directories:** none');
    expect(firstSection).toContain('Uses persistent identifiers:** no');
    expect(firstSection).toContain('Persistent identifiers:** none');
    expect(firstSection).toContain('License in articles:** no');

    expect(report.results[1]?.journal?.policy).not.toHaveProperty('has_deposit_policy');
    expect(report.results[1]?.journal?.policy).not.toHaveProperty('uses_persistent_identifiers');
    expect(report.results[1]?.journal?.policy).not.toHaveProperty('license_in_articles');
    expect(secondSection).toContain('Preservation services:** not recorded');
    expect(secondSection).toContain('Deposit policy:** not recorded');
    expect(secondSection).toContain('Deposit policy directories:** not recorded');
    expect(secondSection).toContain('Uses persistent identifiers:** not recorded');
    expect(secondSection).toContain('Persistent identifiers:** not recorded');
    expect(secondSection).toContain('License in articles:** not recorded');
  });
});

describe('a file that cannot be read', () => {
  const rows: OwnRows = {
    added: [
      [ANNALS, FIRST, '3-May-2015'],
      [LETTERS, SECOND, '3-May-2015'],
    ],
  };
  /** Each would be called absent, or gone without a reason, if a missing source were taken for an empty one. */
  const journals = [
    UNKNOWN,
    { issns: [FIRST] },
    { issns: [UNKNOWN], title: LETTERS },
    { title: ANNALS },
    { title: REVIEWS },
  ];
  const ABSENT = { not_listed: 0, removed_no_reason: 0, title_unmatched: 0 };

  it.each<readonly [Endpoint, string]>([
    ['withdrawn-current', 'withdrawal_log'],
    ['withdrawn-archived', 'withdrawal_log'],
    ['removed-2016', 'withdrawal_log'],
    ['added-current', 'added_log'],
    ['added-archived', 'added_log'],
  ])('%s leaves every entry undetermined', async (file, source) => {
    const { files } = serve(rows);
    files[file] = refused;
    const { counts, deferred, notice, results, sources } = await check(journals);
    expect(counts).toMatchObject({ ...ABSENT, undetermined: 5 });
    expect(deferred).toEqual([]);
    expect(notice).toBe(
      `${source} could not be read. Results left undetermined: 5. Repeat the call for those in a minute.`,
    );
    for (const { guidance, unchecked } of results) {
      expect(unchecked).toEqual([source]);
      expect(guidance).toBe(
        `Not found as listed, but ${source} could not be read, so an earlier listing or a withdrawal is not ruled out. Call oajournals_check_journals again in a minute.`,
      );
    }
    expect(sources.filter(({ checked }) => !checked)).toEqual([
      { checked: false, name: source, url: expect.stringContaining('docs.google.com') },
    ]);
  });

  it.each<readonly [Endpoint]>([['csv-link'], ['csv-file']])(
    '%s also puts off the entries with a title alone',
    async (file) => {
      const { files } = serve(rows);
      files[file] = refused;
      const { counts, deferred, notice, processed, sources, submitted } = await check(journals);
      expect(counts).toMatchObject({ ...ABSENT, undetermined: 3 });
      expect(deferred).toEqual([
        { input: { title: ANNALS }, input_index: 3, reason: 'title_index_unavailable' },
        { input: { title: REVIEWS }, input_index: 4, reason: 'title_index_unavailable' },
      ]);
      expect({ processed, submitted }).toEqual({ processed: 3, submitted: 5 });
      expect(notice).toBe(
        'Entries not processed: 2. Pass the inputs in deferred to oajournals_check_journals again. journal_snapshot could not be read. Results left undetermined: 3. Repeat the call for those in a minute.',
      );
      expect(sources.find(({ name }) => name === 'journal_snapshot')?.checked).toBe(false);
    },
  );

  it('false-claims leaves the statuses as they are, and says that claims were not checked', async () => {
    const { files } = serve({ ...rows, claims: [[ANNALS, FIRST]] });
    files['false-claims'] = htmlAnswer;
    const { counts, notice, results, sources } = await check(journals);
    expect(counts).toMatchObject({
      ambiguous: 1,
      not_listed: 1,
      removed_no_reason: 2,
      title_unmatched: 1,
      undetermined: 0,
    });
    expect(notice).toBe(
      'The false-claims list could not be read, so false claims were not checked.',
    );
    for (const result of results) {
      expect(result).not.toHaveProperty('false_claim');
      expect(result).not.toHaveProperty('unchecked');
    }
    expect(sources.filter(({ checked }) => !checked).map(({ name }) => name)).toEqual([
      'false_claims_list',
    ]);
  });

  it('joins the notices when several are missing', async () => {
    const { files } = serve(rows);
    files['csv-link'] = refused;
    files['false-claims'] = refused;
    expect((await check(journals)).notice).toBe(
      'Entries not processed: 2. Pass the inputs in deferred to oajournals_check_journals again. journal_snapshot could not be read. Results left undetermined: 3. Repeat the call for those in a minute. The false-claims list could not be read, so false claims were not checked.',
    );
  });
});

describe('a live lookup that fails', () => {
  it('for predecessors leaves undetermined what no listed journal answers', async () => {
    const { live } = serve({ listed: [listedJournal(ANNALS, { pissn: FIRST })] });
    live.predecessors = refused;
    const { notice, results } = await check([FIRST, UNKNOWN]);
    expect(results).toMatchObject([
      { status: 'listed' },
      { status: 'undetermined', unchecked: ['predecessors'] },
    ]);
    expect(results[0]).not.toHaveProperty('unchecked');
    expect(notice).toBe(
      'predecessors could not be read. Results left undetermined: 1. Repeat the call for those in a minute.',
    );
  });

  it('is named even when it leaves no result undetermined', async () => {
    const { files } = serve({
      listed: [listedJournal(ANNALS, { pissn: FIRST }), listedJournal(LETTERS, { pissn: UNKNOWN })],
    });
    files['csv-link'] = refused;
    const { counts, notice } = await check([FIRST, UNKNOWN], 'full');
    expect(counts).toMatchObject({ listed: 2, undetermined: 0 });
    expect(notice).toBe(
      'journal_snapshot could not be read. No result is undetermined because of it, and unchecked marks those it could have added to.',
    );
  });

  it('in part puts off the entries it leaves open, and answers the others', async () => {
    const { asked, index, live } = serve({ listed: [listedJournal(ANNALS, { pissn: FIRST })] });
    const last = strangers.at(-1)?.issns[3] ?? '';
    live.issns = (request) =>
      readLookup(request).issns.includes(last) ? refused(request) : index.respond(request);
    const journals = [{ issns: [FIRST] }, ...strangers];
    const { counts, deferred, notice, processed, results } = await check(journals);

    const lost = asked('issns').find((issns) => issns.includes(last)) ?? [];
    const open = journals.flatMap((input, input_index) =>
      input.issns.some((issn) => lost.includes(issn))
        ? { input, input_index, reason: 'deadline' }
        : [],
    );
    expect(open.length).toBeGreaterThan(0);
    expect(deferred).toEqual(open);
    expect(results[0]?.status).toBe('listed');
    expect(counts).toMatchObject({ listed: 1, not_listed: journals.length - 1 - open.length });
    expect(processed).toBe(journals.length - open.length);
    expect(notice).toBe(
      `Entries not processed: ${open.length}. Pass the inputs in deferred to oajournals_check_journals again.`,
    );
  });

  it.each<readonly [string, () => Response, Partial<Failure>, string]>([
    [
      'rate_limited',
      () => new Response('', { headers: { 'retry-after': '90' }, status: 429 }),
      { code: JsonRpcErrorCode.RateLimited, message: expect.stringMatching(/\b90 seconds\b/) },
      RATE_LIMIT_RECOVERY,
    ],
    [
      'upstream_unavailable',
      () => new Response('', { status: 503 }),
      { code: JsonRpcErrorCode.ServiceUnavailable },
      UPSTREAM_RECOVERY,
    ],
    [
      'upstream_rejected',
      () => capturedError('refused_query'),
      { code: JsonRpcErrorCode.ServiceUnavailable },
      'Repeat the call once. If it fails again, send fewer journals in one call.',
    ],
  ])('in every part fails the call as %s', async (reason, answer, expected, hint) => {
    const { asked, live } = serve();
    live.issns = answer;
    const error = await failure({ journals: strangers });
    expect(error).toMatchObject({
      ...expected,
      data: { reason, recovery: { hint }, retryable: true },
    });
    expect(error.data?.retryAfter).toBe(reason === 'rate_limited' ? 90 : undefined);
    expect(asked('predecessors')).toEqual([]);
  });

  it('is not taken for an answer when a renamed field finds nothing', async () => {
    const { live } = serve({ listed: [listedJournal(ANNALS, { pissn: FIRST })] });
    live.issns = () => Response.json({ results: [], total: 0 });
    expect(await failure({ journals: [FIRST, UNKNOWN] })).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('stops when the caller leaves', async () => {
    const { asked, live } = serve();
    const caller = new AbortController();
    live.issns = (request) => {
      const answer = hang(request);
      caller.abort(new DOMException('The caller left.', 'AbortError'));
      return answer;
    };
    const error = await failure({ journals: [FIRST] }, caller.signal);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
      message: expect.stringContaining('The caller left.'),
    });
    expect(asked('issns')).toHaveLength(1);
    expect(asked('predecessors')).toEqual([]);
    expect(clock.elapsedMs()).toBe(0);
  });
});

describe('the most entries one call takes', () => {
  it('answers 1,000 in a summary', async () => {
    serve({ listed: [listedJournal(ANNALS, { pissn: FIRST })] });
    const { counts, deferred, processed, submitted } = await check(Array(1_000).fill(FIRST));
    expect({ deferred, listed: counts.listed, processed, submitted }).toEqual({
      deferred: [],
      listed: 1_000,
      processed: 1_000,
      submitted: 1_000,
    });
  });

  it('answers 375 with the full detail, and hands back the next', async () => {
    const { asked } = serve({ listed: [listedJournal(ANNALS, { pissn: FIRST })] });
    const { deferred, notice, processed, results, submitted } = await check(
      [...Array(375).fill(FIRST), { issns: [UNKNOWN], title: LETTERS }],
      'full',
    );
    expect(deferred).toEqual([
      { input: { issns: [UNKNOWN], title: LETTERS }, input_index: 375, reason: 'over_cap' },
    ]);
    expect(results).toHaveLength(375);
    expect({ processed, submitted }).toEqual({ processed: 375, submitted: 376 });
    expect(notice).toBe(
      'Entries not processed: 1. Pass the inputs in deferred to oajournals_check_journals again.',
    );
    expect(asked('issns')).toEqual([[FIRST]]);
  });
});

/** The path of every value a schema allows, written as {@link leavesOf} writes them. */
function leavesOfSchema(schema: z.core.JSONSchema.BaseSchema, path = ''): string[] {
  if (schema.type === 'array' && typeof schema.items === 'object' && !Array.isArray(schema.items)) {
    return leavesOfSchema(schema.items as z.core.JSONSchema.BaseSchema, `${path}[]`);
  }
  if (!schema.properties) return [path];
  return Object.entries(schema.properties).flatMap(([key, held]) =>
    leavesOfSchema(held as z.core.JSONSchema.BaseSchema, path ? `${path}.${key}` : key),
  );
}

describe('a batch that fills every field', () => {
  const rows: OwnRows = {
    added: [
      [ANNALS, THIRD, '3-May-2015'],
      [REVIEWS, FOURTH, '3-May-2016'],
    ],
    claims: [['Placeholder *Annals*', FIRST]],
    journalFile: [
      COMPLETE_IN_FILE,
      {
        'Alternative title': 'Lettere_di_Prova',
        'Journal ISSN (print version)': '0000-0094',
        'Journal title': LETTERS,
      },
    ],
    listed: [
      COMPLETE,
      listedJournal(LETTERS, {
        alternative_title: 'Lettere_di_Prova',
        pissn: '0000-0094',
        publisher: { name: 'Placeholder & Daughters' },
        ref: { journal: 'https://example.org/letters' },
      }),
    ],
    withdrawn: [
      ['Placeholder *Annals*', SECOND, '4-May-2020', 'Ceased publishing'],
      ['Placeholder *Annals*', SECOND, '5/6/2020', '  Not *open* access; <moved> '],
      ['Placeholder Proceedings', '0000-0108', '4-May-2021', 'Ceased publishing'],
      ['Placeholder Proceedings', '0000-0116', '4-May-2019', 'Ceased publishing'],
    ],
  };

  it('says the same on both surfaces', async () => {
    const { files } = serve(rows);
    const complete = await check(
      [
        { issns: [FIRST, UNKNOWN, MISTYPED], title: LETTERS },
        { issns: [FOURTH] },
        { title: 'Placeholder Proceedings' },
        { title: 'Placeholder' },
        {},
      ],
      'full',
    );
    expect(complete.results.map(({ status }) => status)).toEqual([
      'listed',
      'removed_no_reason',
      'ambiguous',
      'title_unmatched',
      'invalid_input',
    ]);

    // Some fields are set only when a source is missing, so that takes a second call.
    disposeServices();
    initServices({ leastJournals: 1, now: clock.now });
    files['csv-link'] = refused;
    const partial = await check([UNKNOWN, { issns: [MISTYPED], title: ANNALS }]);

    const filled = new Set(
      [complete, partial].flatMap((report) =>
        Object.entries(report).flatMap(([key, held]) => leavesOf(held, key).map(([path]) => path)),
      ),
    );
    const declared = [
      ...leavesOfSchema(z.toJSONSchema(checkJournalsTool.output)),
      ...Object.keys(checkJournalsTool.enrichment ?? {}),
    ];
    expect(declared.length).toBeGreaterThan(80);
    expect(declared.filter((path) => !filled.has(path))).toEqual([]);
  });

  it('would notice a value missing from the text', async () => {
    serve(rows);
    const { structured, text } = await call({ detail: 'full', journals: [FIRST] });
    const report = structured as unknown as Report;
    const without = (value: string) => missingFromText(report, text.replaceAll(value, ''));
    expect(without('CLOCKSS')).toEqual(['result.journal.policy.preservation_services[]: CLOCKSS']);
    expect(without('1234.5')).toEqual(['result.journal.fees.apc_prices[].amount: 1234.5']);
    expect(without('waiver policy no')).toEqual(['result.journal.fees.waiver: false']);
  });
});

describe('similar-title candidates on not_listed, cross-title withdrawals, abbreviations, and live candidate homepages', () => {
  it('renders candidate homepage as a Markdown link and keeps structuredContent and content[] in parity across #20, #24, #32, and #33', async () => {
    serve({
      added: [
        ['Security issues', FIRST, '14-May-2019'],
        ['BMC Urology', SECOND, '1-May-2014'],
      ],
      listed: [
        listedJournal(
          'BMC Urology',
          {
            eissn: SECOND,
            publisher: { name: 'BMC' },
            ref: { journal: 'https://bmcurol.example/journal' },
          },
          '2014-05-01T00:00:00Z',
        ),
      ],
      withdrawn: [
        ['Security issue', FIRST, '17-September-2019', 'Journal not adhering to Best practice'],
      ],
    });

    const { isError, structured, text } = await call({
      journals: [
        { issns: [UNKNOWN], title: 'Security issues (Online)' },
        { title: 'BMC Urol' },
        { issns: [UNKNOWN], title: 'BMC Urol' },
        { issns: [UNKNOWN], title: 'Security' },
      ],
    });
    expect(isError).toBe(false);
    const report = structured as unknown as Report;
    expect(missingFromText(report, text)).toEqual([]);

    expect(report.results[0]).toMatchObject({
      candidates: [
        {
          added_on: '2019-05-14',
          issns: [FIRST],
          listed_now: false,
          title: 'Security issues',
          withdrawn_on: '2019-09-17',
        },
      ],
      candidates_total: 1,
      status: 'not_listed',
    });
    expect(report.results[1]).toMatchObject({
      candidates: [
        {
          added_on: '2014-05-01',
          homepage: 'https://bmcurol.example/journal',
          issns: [SECOND],
          listed_now: true,
          publisher: 'BMC',
          title: 'BMC Urology',
        },
      ],
      candidates_total: 1,
      status: 'title_unmatched',
    });
    expect(report.results[2]?.status).toBe('not_listed');
    expect(report.results[2]?.candidates?.[0]?.homepage).toBe('https://bmcurol.example/journal');
    expect(report.results[3]?.status).toBe('not_listed');
    expect(report.results[3]).not.toHaveProperty('candidates');
    expect(report.results[3]).not.toHaveProperty('candidates_total');

    // Homepage renders as a Markdown link via addressLink()
    expect(text).toContain(
      'homepage: [https://bmcurol.example/journal](<https://bmcurol.example/journal>)',
    );
    expect(text).toContain('Journals with a similar title (titles in all: 1)');
  });

  it('keeps structuredContent and content[] in parity when Stage 5 candidate live lookup fails', async () => {
    const { live } = serve({
      journalFile: [
        {
          'Added on Date': '2020-05-01T00:00:00Z',
          'Journal ISSN (print version)': FIRST,
          'Journal title': 'Offline Annals',
          'Journal URL': 'https://offline-annals.example/',
          Publisher: 'Offline Press',
        },
      ],
    });
    live.issns = refused;

    const { isError, structured, text } = await call({
      journals: [{ title: 'Offline Annals (Online)' }],
    });
    expect(isError).toBe(false);
    const report = structured as unknown as Report;
    expect(missingFromText(report, text)).toEqual([]);
    expect(report.deferred).toEqual([]);
    expect(report.sources[0]).toMatchObject({ checked: false, name: 'live_index' });
    expect(report.results[0]?.candidates?.[0]).not.toHaveProperty('listed_now');
    expect(report.results[0]?.candidates?.[0]?.homepage).toBe('https://offline-annals.example/');
    expect(text).toContain('listed now: not checked');
    expect(text).toContain('live_index:** could not be read in full');
  });

  it('tool and schema descriptions reflect abbreviation suggestions and cross-title candidate dates', () => {
    expect(checkJournalsTool.description).not.toContain('abbreviations are not expanded');
    expect(checkJournalsTool.description).not.toContain('abbreviated titles are not expanded');
    const outputSchema = z.toJSONSchema(checkJournalsTool.output) as {
      properties?: {
        results?: {
          items?: {
            properties?: { candidates?: unknown; candidates_total?: { description?: string } };
          };
        };
      };
    };
    const candidatesJson = JSON.stringify(
      outputSchema.properties?.results?.items?.properties?.candidates,
    );
    const candidatesTotalDescription =
      outputSchema.properties?.results?.items?.properties?.candidates_total?.description;
    const inputJson = JSON.stringify(z.toJSONSchema(checkJournalsTool.input));
    expect(inputJson).not.toContain('abbreviations are not expanded');
    expect(candidatesJson).not.toContain('under this title');
    expect(candidatesJson).toContain('homepage');
    expect(candidatesTotalDescription).toBe(
      'For title_unmatched: how many titles on record contain every word given or, when none does, how many match in the way guidance describes. For not_listed when a similar or abbreviated title matches: how many match in the way guidance describes. It counts titles, and one title can have several journals in candidates. Absent otherwise.',
    );
  });

  it('#38 + 38-S1 + 38-S2: keeps structuredContent and content[] in parity for cross-title withdrawals, blank-title withdrawals, cross-title added_on, and cross-title superseding', async () => {
    serve({
      added: [
        ['Security issues', '2409-7543', '14-May-2019'],
        ['Revista de Humanidades', '2452-445X', '20-April-2026'],
        ['Revista de Humanidades', '1130-5029', '11-September-2014'],
        ['Blank Title Journal', '1444-3775', '10-January-2020'],
        ['DiLEF', '2785-7980', '8-May-2023'],
        ['Research in Arabic Language', '2322-4649', '25-November-2016'],
      ],
      journalFile: [
        {
          'Added on Date': '2026-04-20T06:44:20Z',
          'Journal EISSN (online version)': '2452-445X',
          'Journal ISSN (print version)': '0717-0491',
          'Journal title': 'Revista de Humanidades',
          'Journal URL': 'https://revistahumanidades.unab.cl/',
          Publisher: 'Universidad Andrés Bello',
        },
      ],
      listed: [
        listedJournal(
          'Revista de Humanidades',
          {
            eissn: '2452-445X',
            pissn: '0717-0491',
            publisher: { name: 'Universidad Andrés Bello' },
            ref: { journal: 'https://revistahumanidades.unab.cl/' },
          },
          '2026-04-20T06:44:20Z',
        ),
      ],
      withdrawn: [
        [
          'Security issue',
          '2409-7543',
          '17-September-2019',
          'Journal not adhering to Best practice',
        ],
        [
          'Revista de Humanidade',
          '1130-5029',
          '25-May-2025',
          'Journal not adhering to Best Practice',
        ],
        // 1444-3775 already has a verbatim blank-title withdrawal row in the sample withdrawn-current sheet.
        [
          'DiLEF: Rivista digitale del Dipartimento di Lettere e Filosofia',
          '2785-7980',
          '30-October-2026',
          'Journal not adhering to Best practice',
        ],
        [
          'Research in Arabic Language and Literature',
          '2322-4649, 2008-6466',
          '9-May-2016',
          'the publisher failed to submit a valid reapplication within the given time frame',
        ],
      ],
    });

    const { isError, structured, text } = await call({
      journals: [
        { title: 'Security issues' },
        { title: 'Revista de Humanidades' },
        { title: 'Blank Title Journal' },
        { title: 'DiLEF: Rivista digitale del Dipartimento di Lettere e Filosofia' },
        { title: 'Research in Arabic Language and Literature' },
      ],
    });
    expect(isError).toBe(false);
    const report = structured as unknown as Report;
    expect(missingFromText(report, text)).toEqual([]);

    expect(report.results[0]).toMatchObject({
      added_on: '2019-05-14',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [{ date: '2019-09-17', issns: ['2409-7543'], title: 'Security issue' }],
    });
    expect(report.results[0]?.guidance).toContain(
      'The withdrawal is logged under another title for a shared ISSN, shown in withdrawals. Compare the two titles before treating them as one journal.',
    );
    expect(report.results[1]).toMatchObject({
      candidates: [
        { issns: ['0717-0491', '2452-445X'], listed_now: true, title: 'Revista de Humanidades' },
        {
          added_on: '2014-09-11',
          issns: ['1130-5029'],
          listed_now: false,
          title: 'Revista de Humanidade',
          withdrawn_on: '2025-05-25',
        },
      ],
      status: 'ambiguous',
    });
    expect(report.results[2]).toMatchObject({
      added_on: '2020-01-10',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [{ date: '2026-05-16', issns: ['1444-3775'] }],
    });
    expect(report.results[2]?.guidance).not.toContain('another title');
    expect(report.results[2]?.withdrawals?.[0]).not.toHaveProperty('title');
    expect(text).toContain('title: not recorded');
    expect(report.results[3]).toMatchObject({
      added_on: '2023-05-08',
      matched_by: 'title',
      status: 'withdrawn',
    });
    expect(report.results[4]).toMatchObject({
      added_on: '2016-11-25',
      matched_by: 'title',
      status: 'removed_no_reason',
      withdrawals: [{ date: '2016-05-09', issns: ['2322-4649', '2008-6466'] }],
    });
  });

  it('#43, #49, and #44: keeps structuredContent and content[] in parity across own-withdrawal precedence, embedded ISSNs, and historical sibling pairing', async () => {
    const { asked } = serve({
      added: [
        ['Canadian Journal of Biotechnology', '2560-8304', '20-December-2017'],
        ['Journal of Project Management', '2371-8374', '20-December-2017'],
        ['Journal of large-scale research facilities JLSRF', '2412-8260', '3-April-2017'],
        [
          'Grenze International Journal of Engineering and Technology',
          '2502-7131',
          '15-December-2016',
        ],
      ],
      journalFile: [
        {
          'Added on Date': '2012-11-01T00:00:00Z',
          'Journal EISSN (online version)': '2050-084X',
          'Journal title': 'eLife',
        },
        {
          'Alternative title': 'Ebre 38: Revista Internacional de la Guerra Civil (1936-1939)',
          'Journal EISSN (online version)': '1885-2580',
          'Journal ISSN (print version)': '1696-2672',
          'Journal title': 'Ebre 38',
        },
      ],
      listed: [
        listedJournal('eLife', { eissn: '2050-084X' }),
        listedJournal('Ebre 38', {
          alternative_title: 'Ebre 38: Revista Internacional de la Guerra Civil (1936-1939)',
          eissn: '1885-2580',
          pissn: '1696-2672',
        }),
      ],
      withdrawn: [
        [
          'Journal of Project Management',
          '2371-8374',
          '26-November-2026',
          'Journal not adhering to Best practice',
        ],
        ['Canadian Journal of Biotechnology', '2371-8374', '13-March-2025', 'Ceased publishing'],
        [
          'Journal of large-scale research facilities JLSRF',
          '2364-091X',
          '17-April-2025',
          'Journal not adhering to Best Practice',
        ],
        [
          'Journal für Mineralstoffwechsel & Muskuloskelettale Erkrankungen',
          '2412-8260',
          '20-April-2021',
          'Journal is no longer Open Access',
        ],
        [
          'CESS (Journal of Computer Engineering, System and Science)',
          '2502-7131',
          '17-February-2022',
          'Journal not adhering to Best practice',
        ],
      ],
    });

    const report = await check([
      { title: 'Canadian Journal of Biotechnology' },
      { title: 'Journal of large-scale research facilities JLSRF' },
      { title: 'Grenze International Journal of Engineering and Technology' },
      { title: 'eLife 2050-084X' },
      { title: 'Journal of Project Management, ISSN 2371-8366 (print), 2371-8374 (online)' },
      { title: '(ISSN 2050-084X)' },
      { title: 'Ebre 38: Revista Internacional de la Guerra Civil (1936-1939)' },
      { issns: ['2050-084X'], title: 'eLife' },
      { issns: ['2371-8366'] },
      { issns: ['2371-8366'], title: 'Journal of Project Management' },
    ]);

    // #43
    expect(report.results[0]).toMatchObject({
      added_on: '2017-12-20',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [
        { date: '2025-03-13', issns: ['2371-8374'], title: 'Canadian Journal of Biotechnology' },
      ],
    });
    expect(report.results[0]?.withdrawals).toHaveLength(1);
    expect(report.results[0]?.guidance).not.toContain('another title');
    expect(report.results[1]).toMatchObject({
      added_on: '2017-04-03',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [{ date: '2025-04-17', issns: ['2364-091X'] }],
    });
    expect(report.results[2]).toMatchObject({
      added_on: '2016-12-15',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [{ date: '2022-02-17', issns: ['2502-7131'] }],
    });
    expect(report.results[2]?.guidance).toContain('logged under another title for a shared ISSN');

    // #49
    expect(report.results[3]).toMatchObject({
      guidance: 'Read ISSN 2050-084X from the title.',
      journal: { title: 'eLife' },
      matched_by: 'issn',
      status: 'listed',
      title_matches: true,
    });
    expect(report.results[4]).toMatchObject({
      added_on: '2017-12-20',
      matched_by: 'issn',
      status: 'withdrawn',
    });
    expect(report.results[4]?.guidance).toMatch(
      /^Read ISSNs 2371-8366 and 2371-8374 from the title\./,
    );
    expect(report.results[5]).toMatchObject({
      guidance: 'Read ISSN 2050-084X from the title.',
      journal: { title: 'eLife' },
      matched_by: 'issn',
      status: 'listed',
    });
    expect(report.results[5]).not.toHaveProperty('title_matches');
    expect(report.results[6]).toMatchObject({
      journal: { title: 'Ebre 38' },
      matched_by: 'title',
      status: 'listed',
    });
    expect(report.results[7]).toMatchObject({
      journal: { title: 'eLife' },
      matched_by: 'issn',
      status: 'listed',
      title_matches: true,
    });
    expect(report.results[7]).not.toHaveProperty('guidance');
    expect(asked('issns')).toHaveLength(1);

    // #44 (2371-8366 alone and with title -> withdrawn naming 2371-8374, never Canadian Journal of Biotechnology)
    for (const idx of [8, 9] as const) {
      expect(report.results[idx]).toMatchObject({
        added_on: '2017-12-20',
        matched_by: 'issn',
        status: 'withdrawn',
        withdrawals: [
          {
            date: '2026-11-26',
            issns: ['2371-8374'],
            reason: 'Journal not adhering to Best practice',
            title: 'Journal of Project Management',
          },
        ],
      });
      expect(report.results[idx]?.withdrawals).toHaveLength(1);
      expect(report.results[idx]?.guidance).toContain('2371-8374');
      expect(report.results[idx]?.guidance).toContain('2371-8366');
    }
  });

  it('#44: prefers a live listing on an archived paired ISSN over historical withdrawal and supports fixture archives', async () => {
    disposeServices();
    initServices({
      historicalJournals: createHistoricalJournalsArchive(
        [
          {
            asOf: '2026-10-27',
            country: 'Canada',
            issns: [FIRST, SECOND],
            publisher: 'Paired Press',
            title: 'Paired Live Journal',
          },
        ],
        { asOf: '2026-10-27' },
      ),
      leastJournals: 1,
      now: clock.now,
    });

    serve({
      listed: [listedJournal('Paired Live Journal', { eissn: SECOND })],
      withdrawn: [['Paired Live Journal', SECOND, '26-November-2026', 'Ceased publishing']],
    });

    const report = await check([
      { issns: [FIRST] },
      { issns: [FIRST], title: 'Paired Live Journal' },
    ]);
    expect(report.results[0]).toMatchObject({
      candidates: [{ issns: [SECOND], listed_now: true, title: 'Paired Live Journal' }],
      status: 'ambiguous',
    });
    expect(report.results[0]?.guidance).toContain(FIRST);
    expect(report.results[0]?.guidance).toContain(SECOND);
    expect(report.results[1]).toMatchObject({
      candidates: [{ issns: [SECOND], listed_now: true, title: 'Paired Live Journal' }],
      status: 'ambiguous',
    });
  });

  it('#44 & #49: preserves content[] parity for Row 5/6 extraPaired guidance, single-letter/hyphenated ISSN qualifiers, same-year rejection, and non-ISSN prefixes', async () => {
    disposeServices();
    initServices({
      historicalJournals: createHistoricalJournalsArchive(
        [
          {
            asOf: '2026-10-27',
            issns: [FIRST, THIRD],
            title: 'Paired Same Title',
          },
          {
            asOf: '2026-10-27',
            issns: [SECOND, FOURTH],
            title: 'Paired Old Name',
          },
        ],
        { asOf: '2026-10-27' },
      ),
      leastJournals: 1,
      now: clock.now,
    });

    serve({
      journalFile: [
        { 'Journal EISSN (online version)': THIRD, 'Journal title': 'Paired Same Title' },
        { 'Journal EISSN (online version)': FOURTH, 'Journal title': 'Paired Renamed Live' },
        { 'Journal EISSN (online version)': '2050-084X', 'Journal title': 'eLife' },
      ],
      listed: [
        listedJournal('Paired Same Title', { eissn: THIRD }),
        listedJournal('Paired Renamed Live', { eissn: FOURTH }),
        listedJournal('eLife', { eissn: '2050-084X' }),
      ],
      withdrawn: [['Paired Old Name', SECOND, '1-March-2025', 'Ceased publishing']],
    });

    const report = await check([
      { issns: [SECOND] },
      { issns: [FIRST, SECOND], title: 'Paired Same Title' },
      { title: 'eLife, ISSN (E): 2050-084X' },
      { title: 'Annual Report 2012-2012' },
      { title: 'Contact Journal, Tel: (+886-2) 2050-084X' },
    ]);

    expect(report.results[0]).toMatchObject({
      candidates: [{ issns: [FOURTH], listed_now: true, title: 'Paired Renamed Live' }],
      status: 'withdrawn',
    });
    expect(report.results[0]?.guidance).not.toContain('A journal with the same title');
    expect(report.results[0]?.guidance).toContain(
      `DOAJ's historical journal file pairs ${SECOND} with ${FOURTH}, which is listed now in candidates.`,
    );

    expect(report.results[1]).toMatchObject({
      candidates: [
        { issns: [THIRD], listed_now: true, title: 'Paired Same Title' },
        { issns: [FOURTH], listed_now: true, title: 'Paired Renamed Live' },
      ],
      status: 'withdrawn',
    });
    expect(report.results[1]?.guidance).toContain(
      `A journal with the same title is listed now under other ISSNs, and DOAJ's historical journal file also pairs ${SECOND} with ${FOURTH}, which is listed now in candidates.`,
    );

    expect(report.results[2]).toMatchObject({
      guidance: 'Read ISSN 2050-084X from the title.',
      journal: { title: 'eLife' },
      matched_by: 'issn',
      status: 'listed',
      title_matches: true,
    });
    expect(report.results[3]?.status).toBe('title_unmatched');
    expect(report.results[4]?.status).toBe('title_unmatched');
  });

  it('#44: preserves content[] parity for Row 6 (title_listed_elsewhere) with extraPaired historical pairing', async () => {
    disposeServices();
    initServices({
      historicalJournals: createHistoricalJournalsArchive(
        [
          { asOf: '2026-10-27', issns: [FIRST, THIRD], title: 'Paired Same Title' },
          { asOf: '2026-10-27', issns: [SECOND, FOURTH], title: 'Paired Old Name' },
        ],
        { asOf: '2026-10-27' },
      ),
      leastJournals: 1,
      now: clock.now,
    });
    serve({
      journalFile: [
        { 'Journal EISSN (online version)': THIRD, 'Journal title': 'Paired Same Title' },
        { 'Journal EISSN (online version)': FOURTH, 'Journal title': 'Paired Renamed Live' },
      ],
      listed: [
        listedJournal('Paired Same Title', { eissn: THIRD }),
        listedJournal('Paired Renamed Live', { eissn: FOURTH }),
      ],
    });
    const row6Report = await check([{ issns: [FIRST, SECOND], title: 'Paired Same Title' }]);
    expect(row6Report.results[0]).toMatchObject({
      candidates: [
        { issns: [THIRD], listed_now: true, title: 'Paired Same Title' },
        { issns: [FOURTH], listed_now: true, title: 'Paired Renamed Live' },
      ],
      status: 'ambiguous',
    });
    expect(row6Report.results[0]?.guidance).toContain(
      `DOAJ's historical journal file also pairs ${SECOND} with ${FOURTH}, which is listed now in candidates.`,
    );
  });
});
