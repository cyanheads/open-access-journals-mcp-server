/**
 * @fileoverview In-process cache bounded by age and entry count.
 * @module services/http/ttl-cache
 */

export interface TtlCacheOptions {
  maxEntries: number;
  now: () => number;
  ttlMs: number;
}

/** Evicts the least recently used entry when full. */
export class TtlCache<V> {
  readonly #entries = new Map<string, { expiresAt: number; value: V }>();
  readonly #options: TtlCacheOptions;

  constructor(options: TtlCacheOptions) {
    this.#options = options;
  }

  get(key: string): V | undefined {
    const entry = this.#entries.get(key);
    if (!entry) return;
    this.#entries.delete(key);
    if (entry.expiresAt <= this.#options.now()) return;
    this.#entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V): void {
    this.#entries.delete(key);
    this.#entries.set(key, { expiresAt: this.#options.now() + this.#options.ttlMs, value });
    if (this.#entries.size <= this.#options.maxEntries) return;
    const oldest = this.#entries.keys().next();
    if (!oldest.done) this.#entries.delete(oldest.value);
  }
}
