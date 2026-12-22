/**
 * @fileoverview One fake clock for a whole test: `Date`, timers, and the `now()`
 * the services take move together, and only when the test moves them.
 * @module tests/helpers/fake-clock
 */

import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, beforeEach, vi } from 'vitest';

export const START_TIME = '2026-12-22T12:00:00Z';
export const HOUR_MS = 3_600_000;

/** Turns of the real event loop in which a faked response body is read to its end. */
const TURNS_TO_DRAIN = 6;
/** Drains without a timer to run before the work counts as stuck. It can give up its turn many times in a row. */
const IDLE_DRAINS = 20;

export interface FakeClock {
  /** Moves time by `ms`, running every timer that falls due. */
  advance(ms: number): Promise<void>;
  /** Milliseconds since the test began. */
  elapsedMs(): number;
  /** Milliseconds since the epoch, to pass as a service's `now`. */
  now(): number;
  /**
   * Moves time from one timer to the next until `work` settles, then gives its
   * value or throws its error. Fails when no timer is left and it still waits.
   */
  settle<T>(work: Promise<T>): Promise<T>;
}

/** Call at the top of a `describe` or a file. Each test starts at {@link START_TIME}. */
export function useFakeClock(): FakeClock {
  const start = Date.parse(START_TIME);
  beforeEach(() => {
    vi.useFakeTimers({
      now: start,
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  return {
    async advance(ms) {
      await drain();
      await vi.advanceTimersByTimeAsync(ms);
      await drain();
    },
    elapsedMs: () => Date.now() - start,
    now: () => Date.now(),
    async settle(work) {
      let settled = false;
      const outcome = work.then(
        (value) => {
          settled = true;
          return { ok: true as const, value };
        },
        (error: unknown) => {
          settled = true;
          return { error, ok: false as const };
        },
      );
      for (let idle = 0; ; ) {
        await drain();
        if (settled) break;
        if (vi.getTimerCount() === 0) {
          if (++idle > IDLE_DRAINS) throw new Error('The work waits for something no timer ends.');
          continue;
        }
        idle = 0;
        // The async variant waits on a real timer each time, which is slow on a busy machine.
        vi.advanceTimersToNextTimer();
      }
      const result = await outcome;
      if (!result.ok) throw result.error;
      return result.value;
    },
  };
}

async function drain(): Promise<void> {
  for (let turn = 0; turn < TURNS_TO_DRAIN; turn++) await nextTurn();
}
