/**
 * @fileoverview Creates the services in `setup()`, releases them in
 * `teardown()`, and hands them to the tools.
 * @module services/init-services
 */

import { createFileStore, type FileStore } from '@/services/files/file-store.js';
import type { HistoricalJournalsArchive } from '@/services/files/historical-journals.js';
import { TtlCache } from '@/services/http/ttl-cache.js';
import { createIndexService, type IndexService } from '@/services/index-api/index-service.js';
import type { VenueSample } from '@/services/journals/venue-sample.js';

const VENUE_SAMPLE_TTL_MS = 15 * 60_000;
const VENUE_SAMPLES_KEPT = 50;

/** Milliseconds since the epoch. */
export type Clock = () => number;

export interface ServiceOptions {
  fetch?: typeof globalThis.fetch;
  /** Fixture archive for tests. Defaults to lazy-loading the bundled asset. */
  historicalJournals?: HistoricalJournalsArchive;
  /** Fewest journals the journal CSV may hold. */
  leastJournals?: number;
  now?: Clock;
}

interface Services {
  clock: Clock;
  files: FileStore;
  index: IndexService;
  venueSamples: TtlCache<VenueSample>;
}

let services: Services | undefined;

/** Replaces the services with new ones. Nothing is requested until a tool asks for it. */
export function initServices({
  fetch = globalThis.fetch,
  historicalJournals,
  leastJournals,
  // Read on each call, so a clock faked after this one still counts.
  now = () => Date.now(),
}: ServiceOptions = {}): void {
  disposeServices();
  services = {
    clock: now,
    files: createFileStore({ fetch, historicalJournals, leastJournals, now }),
    index: createIndexService({ fetch, now }),
    venueSamples: new TtlCache({ maxEntries: VENUE_SAMPLES_KEPT, now, ttlMs: VENUE_SAMPLE_TTL_MS }),
  };
}

/** Aborts file loads and rejects queued index requests. Does nothing when there are no services. */
export function disposeServices(): void {
  services?.files.dispose();
  services?.index.dispose();
  services = undefined;
}

function current(): Services {
  if (!services) throw new Error('initServices() has not run.');
  return services;
}

export function getIndexService(): IndexService {
  return current().index;
}

export function getFileStore(): FileStore {
  return current().files;
}

/** The clock behind every deadline, retry, and expiry. */
export function getClock(): Clock {
  return current().clock;
}

/** Article samples of `oajournals_find_venues`, for 15 minutes, at most 50. */
export function getVenueSamples(): TtlCache<VenueSample> {
  return current().venueSamples;
}
