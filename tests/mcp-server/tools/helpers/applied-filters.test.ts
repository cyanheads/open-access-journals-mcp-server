/**
 * @fileoverview The filters a call applied: every kind of value, in the schema
 * and in text.
 * @module tests/mcp-server/tools/helpers/applied-filters.test
 */

import { describe, expect, it } from 'vitest';
import {
  appliedFiltersSchema,
  appliedFiltersText,
} from '@/mcp-server/tools/definitions/_applied-filters.js';
import { type PolicyFilterInput, resolvePolicyFilters } from '@/services/journals/filters.js';
import { parseJournals } from '../../../services/files/support.js';

const { subjects } = parseJournals([{ 'LCC Codes': 'RC254-282', Subjects: 'Medicine: Oncology' }]);

/** What the resolver reports for these inputs, which is what the tools hand on. */
const applied = (input: Partial<PolicyFilterInput>) =>
  resolvePolicyFilters({ apc_currency: 'USD', ...input }, subjects).applied;

describe('the filters applied', () => {
  it('are "none" when no filter was given', () => {
    expect(appliedFiltersSchema.parse(applied({}))).toEqual({});
    expect(appliedFiltersText(applied({}))).toBe('**Filters:** none');
  });

  it('are all there, whatever kind of value each has', () => {
    const every = applied({
      added_since: '2024-02-01',
      apc_currency: 'EUR',
      author_keeps_copyright: true,
      country: ['ir', 'BR'],
      fees: 'apc',
      language: ['es'],
      license: ['CC BY', 'CC0'],
      max_apc: 0,
      max_weeks: 12,
      preserved: false,
      publisher: ['University Press'],
      review_process: ['Open peer review'],
      subject: ['Oncology'],
      waiver: false,
    });
    expect(appliedFiltersSchema.parse(every)).toEqual({
      added_since: '2024-02-01',
      apc_currency: 'EUR',
      author_keeps_copyright: true,
      country: ['Iran, Islamic Republic of', 'Brazil'],
      fees: 'apc',
      language: ['Spanish'],
      license: ['CC BY', 'CC0'],
      max_apc: 0,
      max_weeks: 12,
      preserved: false,
      publisher: ['University Press'],
      review_process: ['Open peer review'],
      subject: ['Oncology'],
      waiver: false,
    });
    const [label, text] = appliedFiltersText(every).split(':** ');
    expect(label).toBe('**Filters');
    expect(text?.split('; ').toSorted()).toEqual([
      'added_since = 2024-02-01',
      'apc_currency = EUR',
      'author_keeps_copyright = yes',
      'country = Iran, Islamic Republic of | Brazil',
      'fees = apc',
      'language = Spanish',
      'license = CC BY | CC0',
      'max_apc = 0',
      'max_weeks = 12',
      'preserved = no',
      'publisher = University Press',
      'review_process = Open peer review',
      'subject = Oncology',
      'waiver = no',
    ]);
  });

  it('keep Markdown in a name as text', () => {
    expect(appliedFiltersText(applied({ publisher: ['*A* | B', '[C](x)'] }))).toBe(
      String.raw`**Filters:** publisher = \*A\* \| B | \[C\](x)`,
    );
  });
});
