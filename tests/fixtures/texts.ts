/**
 * @fileoverview Texts of `docs/design.md` that more than one tool gives word for
 * word, and the failures that carry them.
 * @module tests/fixtures/texts
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

export const FILES_RECOVERY =
  "A source file has not loaded yet. Repeat the call in a minute; oajournals_list_reference topic coverage shows each file's state.";

export const CURSOR_RECOVERY =
  'Repeat the call with exactly the inputs that returned the cursor, or drop cursor to start from the first page.';

export const UNKNOWN_VALUE_RECOVERY =
  'Call oajournals_list_reference with topic subjects, countries, or languages and part of the name in contains, then pass a returned value.';

export const RATE_LIMIT_RECOVERY =
  'Wait the number of seconds this error states, then repeat the same call.';

export const UPSTREAM_RECOVERY =
  'DOAJ did not answer, or its answer could not be used. Repeat the same call in a minute.';

/** The notice of `max_apc` without `fees`, in the default currency. */
export const NO_APC_KEPT =
  'Journals with no APC are included. Those that charge one but quote no price in USD are left out.';

/** The failure of a call that needs a file which has not loaded. */
export const FILES_UNAVAILABLE = {
  code: JsonRpcErrorCode.ServiceUnavailable,
  data: { reason: 'files_unavailable', recovery: { hint: FILES_RECOVERY }, retryable: true },
};

/** The failure of a call whose cursor is turned down. */
export function invalidCursor(message: string) {
  return {
    code: JsonRpcErrorCode.ValidationError,
    data: { reason: 'invalid_cursor', recovery: { hint: CURSOR_RECOVERY } },
    message,
  };
}
