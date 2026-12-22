/**
 * @fileoverview The `filters_applied` field of every tool that filters: its
 * schema and its line of Markdown.
 * @module mcp-server/tools/definitions/_applied-filters
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { AppliedFilters } from '@/services/journals/filters.js';
import { labeled, recorded, recordedList } from './_text.js';

export const appliedFiltersSchema = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))
  .describe(
    'Each filter by input name, with its values as they were understood: names in place of codes, for example. Empty when no filter was given.',
  );

export function appliedFiltersText(applied: AppliedFilters): string {
  const filters = Object.entries(applied).map(
    ([name, value]) => `${name} = ${Array.isArray(value) ? recordedList(value) : recorded(value)}`,
  );
  return labeled('Filters', filters.length > 0 ? filters.join('; ') : 'none');
}
