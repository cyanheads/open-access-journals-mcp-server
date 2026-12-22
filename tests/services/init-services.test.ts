/**
 * @fileoverview Creating, replacing, and disposing of the services, and what the
 * accessors do before and after.
 * @module tests/services/init-services.test
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  disposeServices,
  getClock,
  getFileStore,
  getIndexService,
  getVenueSamples,
  initServices,
} from '@/services/init-services.js';
import { startCall } from '../helpers/call-context.js';
import { useFakeClock } from '../helpers/fake-clock.js';
import { fixtureRecord } from '../helpers/fixtures.js';
import { simulateIndex } from '../helpers/simulated-index.js';
import { hostRoute, useUpstream } from '../helpers/upstream.js';
import { type Endpoint, fakeUpstream, heldAnswer } from './files/support.js';

const clock = useFakeClock();
/** Stands in for the global `fetch`. */
const upstream = useUpstream();

const ACCESSORS = { getClock, getFileStore, getIndexService, getVenueSamples };

const WAIT_MS = 45_000;
/** A caller that never gives up. */
const patient = new AbortController().signal;
const SAMPLE = { journals: [], matchingTotal: 0, sampled: 0 };

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeEach(() => {
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
});
afterEach(() => {
  disposeServices();
  process.off('unhandledRejection', onUnhandled);
});

describe.each(Object.entries(ACCESSORS))('%s', (_, accessor) => {
  it('throws before the services exist', () => {
    expect(() => accessor()).toThrow('initServices() has not run.');
  });

  it('gives the same thing on each call until the services are replaced', () => {
    initServices({ now: clock.now });
    const first = accessor();
    expect(accessor()).toBe(first);
    initServices({ now: () => 0 });
    expect(accessor()).not.toBe(first);
  });

  it('throws again after disposal', () => {
    initServices();
    disposeServices();
    expect(() => accessor()).toThrow('initServices() has not run.');
  });
});

describe('creating the services', () => {
  it('requests nothing', async () => {
    initServices();
    await clock.advance(24 * 3_600_000);
    expect(upstream.calls).toEqual([]);
  });

  it('hands the given fetch and clock to the files and the index', async () => {
    const files = fakeUpstream();
    const index = simulateIndex([fixtureRecord('index-api/journal-search-one-issn.json')]);
    const now = () => Date.parse('2026-12-24T00:00:00Z');
    initServices({
      fetch: (input, init) => {
        const request = new Request(input, init);
        const isSearch = new URL(request.url).pathname.startsWith('/api/');
        return isSearch ? Promise.resolve(index.respond(request)) : files.fetch(request);
      },
      now,
    });
    expect(getClock()).toBe(now);
    expect(await getFileStore().falseClaims(patient, WAIT_MS)).toMatchObject({ loaded: true });
    expect(getFileStore().status().false_claims_list.checkedAt).toBe('2026-12-24T00:00:00.000Z');
    const { found } = await getIndexService().findJournalsByIssn(['1932-6203'], startCall());
    expect([...found.keys()]).toEqual(['1932-6203']);
    expect(index.seen).toHaveLength(1);
    // The global fetch was left alone.
    expect(upstream.calls).toEqual([]);
  });

  it('uses the global fetch and the current time when given neither', async () => {
    const files = fakeUpstream();
    upstream.route(hostRoute('docs.google.com', files.fetch));
    initServices();
    await clock.advance(90_000);
    expect(getClock()()).toBe(Date.parse('2026-12-22T12:01:30Z'));
    expect(await getFileStore().falseClaims(patient, WAIT_MS)).toMatchObject({ loaded: true });
    expect(files.requested()).toEqual(['false-claims']);
  });

  it('keeps an article sample for 15 minutes', async () => {
    initServices({ now: clock.now });
    getVenueSamples().set('malaria', SAMPLE);
    await clock.advance(15 * 60_000 - 1);
    expect(getVenueSamples().get('malaria')).toBe(SAMPLE);
    await clock.advance(1);
    expect(getVenueSamples().get('malaria')).toBeUndefined();
  });

  it('keeps 50 article samples and drops the one unused for longest', () => {
    initServices({ now: clock.now });
    const samples = getVenueSamples();
    for (let i = 1; i <= 50; i++) samples.set(`topic ${i}`, SAMPLE);
    expect(samples.get('topic 1')).toBe(SAMPLE);
    samples.set('topic 51', SAMPLE);
    expect(samples.get('topic 1')).toBe(SAMPLE);
    expect(samples.get('topic 2')).toBeUndefined();
  });
});

describe('disposal', () => {
  it('does nothing when there are no services, or a second time', () => {
    expect(() => disposeServices()).not.toThrow();
    initServices();
    disposeServices();
    expect(() => disposeServices()).not.toThrow();
  });

  /** Services whose journal link and false-claims sheet never answer. */
  function initWithHeldFiles() {
    const files = fakeUpstream();
    const held = (['csv-link', 'false-claims'] satisfies Endpoint[]).map((endpoint) => {
      const answer = heldAnswer(files.answers[endpoint]);
      files.answers[endpoint] = answer.respond;
      return answer;
    });
    initServices({ fetch: files.fetch, now: clock.now });
    return { aborts: () => held.map(({ aborts }) => aborts()), files };
  }

  it.each([
    ['disposing of them', () => disposeServices()],
    ['replacing them', () => initServices({ now: clock.now })],
  ])('ends loads that are running, on %s, without an unhandled rejection', async (_, end) => {
    const { aborts, files } = initWithHeldFiles();
    const store = getFileStore();
    const reads = [store.journals(patient, WAIT_MS), store.falseClaims(patient, WAIT_MS)];
    // Moves no time, and lets both requests start.
    await clock.advance(0);
    expect(files.requested()).toEqual(['csv-link', 'false-claims']);
    end();
    expect((await Promise.all(reads)).map(({ loaded }) => loaded)).toEqual([false, false]);
    await clock.advance(0);
    expect(aborts()).toEqual([1, 1]);
    expect(unhandled).toEqual([]);
  });

  it('ends a load nobody waits for any more', async () => {
    const { aborts } = initWithHeldFiles();
    const caller = new AbortController();
    const read = getFileStore().journals(caller.signal, WAIT_MS);
    const outcome = expect(read).rejects.toThrow('gone');
    await clock.advance(0);
    caller.abort(new Error('gone'));
    await outcome;
    disposeServices();
    await clock.advance(0);
    expect(aborts()).toEqual([1, 0]);
    expect(unhandled).toEqual([]);
  });

  it('turns down index requests that are still queued', async () => {
    const index = simulateIndex([fixtureRecord('index-api/journal-search-one-issn.json')]);
    upstream.route(hostRoute('doaj.org', index.respond));
    initServices({ now: clock.now });
    // Requests start half a second apart, so the second one waits.
    const lookups = ['1932-6203', '2045-2322'].map((issn) =>
      getIndexService().findJournalsByIssn([issn], startCall()),
    );
    const outcomes = Promise.allSettled(lookups);
    await clock.advance(0);
    disposeServices();
    expect((await clock.settle(outcomes)).map(({ status }) => status)).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(index.seen).toHaveLength(1);
    expect(unhandled).toEqual([]);
  });
});
