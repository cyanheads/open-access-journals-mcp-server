/**
 * @fileoverview The part of a topic's article sample that is kept between calls:
 * its articles grouped by journal, before any filter.
 * @module services/journals/venue-sample
 */

import type { ArticleRow } from '@/services/index-api/mappers.js';

/** An article shown as evidence that a journal publishes on the topic. */
export type VenueExample = Pick<ArticleRow, 'doi' | 'record_url' | 'title' | 'year'>;

/** An example with what orders it against those of another group of the same journal. */
export interface SampledExample {
  article: VenueExample;
  /** Place in the sample, from 0 for the newest article. */
  position: number;
}

/** One journal's share of the sample. */
export interface SampledJournal {
  /** Sampled articles in this journal. */
  articles: number;
  /** Its two newest articles in the sample, or the only one. */
  examples: readonly SampledExample[];
  /** Every ISSN its sampled articles give for it, as `NNNN-NNNC`. */
  issns: readonly string[];
  /** Date of its newest article, `YYYY-MM`, or `YYYY` without a month. Absent when no article has a year. */
  newest?: string;
}

export interface VenueSample {
  journals: readonly SampledJournal[];
  /** Articles that match the topic, read or not. */
  matchingTotal: number;
  /** Articles read. */
  sampled: number;
}
