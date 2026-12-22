/**
 * @fileoverview The bounds of the in-process cache: age and entry count.
 * @module tests/services/http/ttl-cache.test
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { TtlCache } from '@/services/http/ttl-cache.js';

describe('TtlCache', () => {
  let now: number;
  let cache: TtlCache<string>;
  beforeEach(() => {
    now = 1_000;
    cache = new TtlCache({ maxEntries: 2, now: () => now, ttlMs: 100 });
  });

  it('returns what was set, and nothing for another key', () => {
    cache.set('a', 'one');
    expect(cache.get('a')).toBe('one');
    expect(cache.get('b')).toBeUndefined();
  });

  it('keeps an entry until its time is up', () => {
    cache.set('a', 'one');
    now += 99;
    expect(cache.get('a')).toBe('one');
    now += 1;
    expect(cache.get('a')).toBeUndefined();
  });

  it('does not extend an entry by reading it', () => {
    cache.set('a', 'one');
    now += 60;
    cache.get('a');
    now += 60;
    expect(cache.get('a')).toBeUndefined();
  });

  it('starts the time again when a key is set again', () => {
    cache.set('a', 'one');
    now += 60;
    cache.set('a', 'two');
    now += 60;
    expect(cache.get('a')).toBe('two');
  });

  it('drops the oldest entry when full', () => {
    cache.set('a', 'one');
    cache.set('b', 'two');
    cache.set('c', 'three');
    expect([cache.get('a'), cache.get('b'), cache.get('c')]).toEqual([undefined, 'two', 'three']);
  });

  it('counts a read as use, so the entry read longest ago goes first', () => {
    cache.set('a', 'one');
    cache.set('b', 'two');
    cache.get('a');
    cache.set('c', 'three');
    expect([cache.get('a'), cache.get('b'), cache.get('c')]).toEqual(['one', undefined, 'three']);
  });

  it('drops nothing when a full cache sets a key it holds', () => {
    cache.set('a', 'one');
    cache.set('b', 'two');
    cache.set('b', 'new');
    expect([cache.get('a'), cache.get('b')]).toEqual(['one', 'new']);
  });

  it('keeps keys that name object properties apart', () => {
    expect(cache.get('__proto__')).toBeUndefined();
    cache.set('constructor', 'one');
    expect(cache.get('constructor')).toBe('one');
  });
});
