/**
 * @fileoverview The context and deadline a tool handler hands to the services.
 * @module tests/helpers/call-context
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { createMockContext, type MockContextLogger } from '@cyanheads/mcp-ts-core/testing';
import { type CallDeadline, callDeadline } from '@/services/http/deadline.js';

/** What a tool call may take, and so what it has left to wait at its start. */
export const CALL_BUDGET_MS = 45_000;

/** The signal of a caller that never gives up. */
export const patient: AbortSignal = new AbortController().signal;

export interface TestCall {
  ctx: Context;
  deadline: CallDeadline;
  /** What the call logged, in order. */
  logged: MockContextLogger['calls'];
}

export interface TestCallOptions {
  /** Time the call has. Defaults to the server's own budget. */
  budgetMs?: number;
  signal?: AbortSignal;
}

/** A call that begins now. Under a fake clock, that is the fake now. */
export function startCall({ budgetMs, signal }: TestCallOptions = {}): TestCall {
  const ctx = createMockContext(signal ? { signal } : {});
  return {
    ctx,
    deadline: callDeadline(ctx, () => Date.now(), budgetMs),
    logged: (ctx.log as MockContextLogger).calls,
  };
}
