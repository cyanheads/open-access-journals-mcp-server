/**
 * @fileoverview Checks that work grows with its input and no faster. Measured in
 * the processor time of this thread, so that a busy machine doesn't fail it.
 * @module tests/helpers/cpu-time
 */

import { expect } from 'vitest';

/** 64 times apart. Quadratic work would take 4,096 times as long. */
const SIZES = [5_000, 40_000, 320_000] as const;
const MOST_GROWTH = 256;
const MOST_MS = 2_000;

/** Below this a reading is mostly the clock's own step. */
const LEAST_MS = 0.05;

function cpuMs(run: () => unknown): number {
  const start = process.threadCpuUsage();
  run();
  const { system, user } = process.threadCpuUsage(start);
  return (user + system) / 1_000;
}

function leastOf(times: number, run: () => unknown): number {
  return Math.min(...Array.from({ length: times }, () => cpuMs(run)));
}

/**
 * Times the work at each size, smallest first, and stops at the first size that
 * is over the bound. The smallest is timed again beside each larger one, since
 * its first runs are slow.
 * @param prepare builds the input for a number of characters, and returns the work
 */
export function expectLinear(prepare: (chars: number) => () => unknown): void {
  const [smallest, ...larger] = SIZES;
  const small = prepare(smallest);
  let base = leastOf(5, small);
  for (const size of larger) {
    const time = leastOf(3, prepare(size));
    base = Math.min(base, leastOf(5, small));
    expect(time, `${size} characters`).toBeLessThan(MOST_MS);
    expect(time / Math.max(base, LEAST_MS), `growth to ${size} characters`).toBeLessThan(
      MOST_GROWTH,
    );
  }
}
