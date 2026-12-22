/**
 * @fileoverview One deadline per tool call, shared by file waits, queueing,
 * retries, and body reads.
 * @module services/http/deadline
 */

/** Below the 60 s at which common clients give up on a tool call. */
export const CALL_BUDGET_MS = 45_000;

export interface CallDeadline {
  /** Milliseconds left, never negative. */
  remainingMs(): number;
}

/**
 * The deadline of a call that began at `ctx.timestamp`. Pass a smaller
 * `budgetMs` to end one stage early and keep time for the next.
 */
export function callDeadline(
  ctx: { timestamp: string },
  now: () => number,
  budgetMs: number = CALL_BUDGET_MS,
): CallDeadline {
  const endsAt = Date.parse(ctx.timestamp) + budgetMs;
  return { remainingMs: () => Math.max(0, endsAt - now()) };
}

export type WaitOutcome<T> = { done: true; value: T } | { done: false };

/**
 * Waits for shared work without owning it: a timeout or an abort ends this wait
 * and leaves the work running for its other waiters. Rejects with the signal's
 * reason on abort, and with the work's own error when it fails in time.
 */
export function waitFor<T>(
  work: Promise<T>,
  signal: AbortSignal,
  ms: number,
): Promise<WaitOutcome<T>> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const stop = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      stop();
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      stop();
      resolve({ done: false });
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        stop();
        resolve({ done: true, value });
      },
      (error: unknown) => {
        stop();
        reject(error);
      },
    );
  });
}
