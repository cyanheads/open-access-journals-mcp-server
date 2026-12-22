/**
 * @fileoverview The deadline of a call, and waits on work that others share.
 * @module tests/services/http/deadline.test
 */

import { describe, expect, it } from 'vitest';
import { callDeadline, waitFor } from '@/services/http/deadline.js';
import { START_TIME, useFakeClock } from '../../helpers/fake-clock.js';

const clock = useFakeClock();
const ctx = { timestamp: START_TIME };

describe('the deadline of a call', () => {
  it('is 45 s after the call began, however late it is asked for', async () => {
    await clock.advance(10_000);
    const deadline = callDeadline(ctx, clock.now);
    expect(deadline.remainingMs()).toBe(35_000);
    await clock.advance(34_999);
    expect(deadline.remainingMs()).toBe(1);
  });

  it('is never negative', async () => {
    const deadline = callDeadline(ctx, clock.now);
    await clock.advance(45_000);
    expect(deadline.remainingMs()).toBe(0);
    await clock.advance(60_000);
    expect(deadline.remainingMs()).toBe(0);
  });

  it('can end a stage early', async () => {
    const stage = callDeadline(ctx, clock.now, 30_000);
    await clock.advance(12_000);
    expect(stage.remainingMs()).toBe(18_000);
  });

  it('reads the clock it was given', () => {
    let now = Date.parse(START_TIME);
    const deadline = callDeadline(ctx, () => now);
    now += 5_000;
    expect(deadline.remainingMs()).toBe(40_000);
  });
});

describe('waiting for shared work', () => {
  const signal = new AbortController().signal;

  it('gives the value when the work ends in time', async () => {
    const work = Promise.withResolvers<string>();
    const wait = waitFor(work.promise, signal, 1_000);
    await clock.advance(999);
    work.resolve('loaded');
    expect(await wait).toEqual({ done: true, value: 'loaded' });
  });

  it('gives up after the time given, and leaves the work running for others', async () => {
    const work = Promise.withResolvers<string>();
    const short = waitFor(work.promise, signal, 1_000);
    const long = waitFor(work.promise, signal, 5_000);
    await clock.advance(1_000);
    expect(await short).toEqual({ done: false });
    work.resolve('loaded');
    expect(await long).toEqual({ done: true, value: 'loaded' });
  });

  it('rejects with the error of the work when it fails in time', async () => {
    const error = new Error('The download failed.');
    await expect(waitFor(Promise.reject(error), signal, 1_000)).rejects.toBe(error);
  });

  it('rejects with the reason of an abort, and leaves the other waits alone', async () => {
    const work = Promise.withResolvers<string>();
    const controller = new AbortController();
    const reason = { client: 'gone' };
    const aborted = waitFor(work.promise, controller.signal, 1_000);
    const other = waitFor(work.promise, signal, 1_000);
    controller.abort(reason);
    await expect(aborted).rejects.toBe(reason);
    work.resolve('loaded');
    expect(await other).toEqual({ done: true, value: 'loaded' });
  });

  it('rejects at once when the signal is already aborted, even for finished work', async () => {
    const reason = new Error('The client went away.');
    await expect(waitFor(Promise.resolve('loaded'), AbortSignal.abort(reason), 1_000)).rejects.toBe(
      reason,
    );
  });

  it('ignores work that fails after the wait is over', async () => {
    const work = Promise.withResolvers<string>();
    const wait = waitFor(work.promise, signal, 1_000);
    await clock.advance(1_000);
    expect(await wait).toEqual({ done: false });
    work.reject(new Error('Too late to matter.'));
    // An unhandled rejection would fail the run.
    await clock.advance(1_000);
  });
});
