import { describe, it, expect } from 'vitest';
import { createAggregator, estimatePercentile, LATENCY_BUCKET_BOUNDS } from './aggregator.ts';

describe('createAggregator', () => {
  describe('call counting and status classes', () => {
    it('counts calls and groups statuses into classes', () => {
      const agg = createAggregator();
      agg.record('/api/users', 'GET', 200, 30);
      agg.record('/api/users', 'GET', 301, 30);
      agg.record('/api/users', 'GET', 404, 30);
      agg.record('/api/users', 'GET', 500, 30);
      agg.record('/api/users', 'GET', 100, 30); // 1xx informational -> other

      const s = agg.get('/api/users', 'GET')!;
      expect(s.callCount).toBe(5);
      expect(s.statusClasses).toEqual({ '2xx': 1, '3xx': 1, '4xx': 1, '5xx': 1, other: 1 });
    });

    it('templates the URL into the endpoint key', () => {
      const agg = createAggregator();
      agg.record('/api/users/12345', 'GET', 200, 30);
      agg.record('/api/users/67890', 'GET', 200, 30);

      // Both collapse to the same templated endpoint.
      expect(agg.getAll()).toHaveLength(1);
      const s = agg.get('/api/users/:id', 'GET')!;
      expect(s.endpoint).toBe('/api/users/:id');
      expect(s.callCount).toBe(2);
    });

    it('separates by method', () => {
      const agg = createAggregator();
      agg.record('/api/users', 'GET', 200, 30);
      agg.record('/api/users', 'POST', 201, 30);
      expect(agg.getAll()).toHaveLength(2);
      expect(agg.get('/api/users', 'GET')!.callCount).toBe(1);
      expect(agg.get('/api/users', 'POST')!.callCount).toBe(1);
    });
  });

  describe('latency histogram', () => {
    it('buckets timings by upper bound', () => {
      const agg = createAggregator();
      agg.record('/api/x', 'GET', 200, 30); // <= 50  -> index 2
      agg.record('/api/x', 'GET', 200, 600); // <= 1000 -> index 6
      agg.record('/api/x', 'GET', 200, 9000); // overflow -> last index

      const s = agg.get('/api/x', 'GET')!;
      const lastIdx = LATENCY_BUCKET_BOUNDS.length;
      expect(s.latencyBuckets[2]).toBe(1);
      expect(s.latencyBuckets[6]).toBe(1);
      expect(s.latencyBuckets[lastIdx]).toBe(1);
    });

    it('tracks latencySum and latencyMax', () => {
      const agg = createAggregator();
      agg.record('/api/x', 'GET', 200, 30);
      agg.record('/api/x', 'GET', 200, 600);
      agg.record('/api/x', 'GET', 200, 9000);

      const s = agg.get('/api/x', 'GET')!;
      expect(s.latencySum).toBe(9630);
      expect(s.latencyMax).toBe(9000);
    });
  });

  describe('estimatePercentile', () => {
    it('estimates p50/p95/p99 from the histogram', () => {
      const agg = createAggregator();
      for (let i = 0; i < 50; i++) agg.record('/api/x', 'GET', 200, 5); // <=10  bucket 0
      for (let i = 0; i < 45; i++) agg.record('/api/x', 'GET', 200, 30); // <=50  bucket 2
      for (let i = 0; i < 5; i++) agg.record('/api/x', 'GET', 200, 9000); // overflow

      const s = agg.get('/api/x', 'GET')!;
      expect(estimatePercentile(s, 0.5)).toBe(10); // cumulative hits 50 in bucket 0
      expect(estimatePercentile(s, 0.95)).toBe(50); // reaches 95 in bucket 2
      expect(estimatePercentile(s, 0.99)).toBe(9000); // tail in overflow -> max
    });

    it('returns 0 for an endpoint with no calls', () => {
      const agg = createAggregator();
      agg.record('/api/x', 'GET', 200, 30);
      const s = agg.get('/api/x', 'GET')!;
      s.callCount = 0; // force the empty branch
      expect(estimatePercentile(s, 0.95)).toBe(0);
    });
  });

  describe('endpoint cap (LRU eviction)', () => {
    it('evicts the least-recently-seen endpoint and counts the drop', () => {
      let clock = 0;
      const agg = createAggregator({ maxEndpoints: 2, now: () => clock++ });

      agg.record('/api/a', 'GET', 200, 10); // a
      agg.record('/api/b', 'GET', 200, 10); // b
      agg.record('/api/a', 'GET', 200, 10); // touch a -> a is now most-recent
      agg.record('/api/c', 'GET', 200, 10); // new -> evicts b (oldest)

      expect(agg.getAll()).toHaveLength(2);
      expect(agg.get('/api/b', 'GET')).toBeUndefined();
      expect(agg.get('/api/a', 'GET')).toBeDefined();
      expect(agg.get('/api/c', 'GET')).toBeDefined();
      expect(agg.droppedEndpoints()).toBe(1);
    });

    it('clear() resets stats and the dropped counter', () => {
      const agg = createAggregator({ maxEndpoints: 1 });
      agg.record('/api/a', 'GET', 200, 10);
      agg.record('/api/b', 'GET', 200, 10); // evicts a
      expect(agg.droppedEndpoints()).toBe(1);

      agg.clear();
      expect(agg.getAll()).toHaveLength(0);
      expect(agg.droppedEndpoints()).toBe(0);
    });
  });

  describe('duplicate / redundant-call detection', () => {
    it('flags an identical request line repeated within the window', () => {
      let clock = 0;
      const agg = createAggregator({ duplicateWindowMs: 1000, now: () => clock });

      agg.record('/api/users', 'GET', 200, 10); // t=0, first sighting
      clock = 500;
      agg.record('/api/users', 'GET', 200, 10); // within 1000ms -> duplicate

      expect(agg.get('/api/users', 'GET')!.duplicateCount).toBe(1);
    });

    it('does not flag the same call spaced beyond the window', () => {
      let clock = 0;
      const agg = createAggregator({ duplicateWindowMs: 1000, now: () => clock });

      agg.record('/api/users', 'GET', 200, 10); // t=0
      clock = 2000;
      agg.record('/api/users', 'GET', 200, 10); // 2000ms later -> not a duplicate

      expect(agg.get('/api/users', 'GET')!.duplicateCount).toBe(0);
    });

    it('treats different methods / paths as distinct signatures', () => {
      let clock = 0;
      const agg = createAggregator({ duplicateWindowMs: 1000, now: () => clock++ });
      agg.record('/api/users', 'GET', 200, 10);
      agg.record('/api/users', 'POST', 201, 10);
      agg.record('/api/orders', 'GET', 200, 10);

      expect(agg.get('/api/users', 'GET')!.duplicateCount).toBe(0);
      expect(agg.get('/api/users', 'POST')!.duplicateCount).toBe(0);
      expect(agg.get('/api/orders', 'GET')!.duplicateCount).toBe(0);
    });

    it('does not flag two calls to the same endpoint with different query params as duplicates', () => {
      let clock = 0;
      const agg = createAggregator({ duplicateWindowMs: 1000, now: () => clock });
      agg.record('/api/search?q=cats', 'GET', 200, 10); // t=0
      clock = 100;
      agg.record('/api/search?q=dogs', 'GET', 200, 10); // different query, well within the window

      expect(agg.get('/api/search', 'GET')!.duplicateCount).toBe(0);
    });

    it('flags two calls with the same query params, regardless of param order, as a duplicate', () => {
      let clock = 0;
      const agg = createAggregator({ duplicateWindowMs: 1000, now: () => clock });
      agg.record('/api/search?q=cats&limit=10', 'GET', 200, 10); // t=0
      clock = 100;
      agg.record('/api/search?limit=10&q=cats', 'GET', 200, 10); // same params, reordered

      expect(agg.get('/api/search', 'GET')!.duplicateCount).toBe(1);
    });

    it('flags two calls with identical query params as a duplicate, same as no query at all', () => {
      let clock = 0;
      const agg = createAggregator({ duplicateWindowMs: 1000, now: () => clock });
      agg.record('/api/search?q=cats', 'GET', 200, 10); // t=0
      clock = 100;
      agg.record('/api/search?q=cats', 'GET', 200, 10);

      expect(agg.get('/api/search', 'GET')!.duplicateCount).toBe(1);
    });

    it('still groups endpoint stats coarsely regardless of query params', () => {
      const agg = createAggregator();
      agg.record('/api/search?q=cats', 'GET', 200, 10);
      agg.record('/api/search?q=dogs', 'GET', 200, 10);
      agg.record('/api/search', 'GET', 200, 10);

      // All three collapse into one EndpointStats row — query-param granularity belongs to
      // duplicate detection only, not endpoint aggregation.
      expect(agg.getAll()).toHaveLength(1);
      expect(agg.get('/api/search', 'GET')!.callCount).toBe(3);
    });

    it('bounds the signature map with a FIFO cap', () => {
      let clock = 0;
      const agg = createAggregator({ maxSignatures: 2, now: () => clock++ });

      agg.record('/api/a', 'GET', 200, 10);
      agg.record('/api/b', 'GET', 200, 10);
      agg.record('/api/c', 'GET', 200, 10); // evicts /api/a signature

      expect(agg._signatureCount()).toBe(2);
    });

    it('does not flag a duplicate whose signature was evicted', () => {
      let clock = 0;
      const agg = createAggregator({ maxSignatures: 2, duplicateWindowMs: 10000, now: () => clock });

      agg.record('/api/a', 'GET', 200, 10); // t=0, sig a
      clock = 1;
      agg.record('/api/b', 'GET', 200, 10); // sig b
      clock = 2;
      agg.record('/api/c', 'GET', 200, 10); // sig c -> evicts a
      clock = 3;
      agg.record('/api/a', 'GET', 200, 10); // a is back but its timestamp was evicted

      // Within the 10s window, but a's prior timestamp is gone -> not counted as duplicate.
      expect(agg.get('/api/a', 'GET')!.duplicateCount).toBe(0);
    });
  });

  describe('values-free guarantee', () => {
    it('stores no PII-bearing values, only templated endpoint + numeric aggregates', () => {
      const agg = createAggregator();
      // Even if a caller passes a PII-laden URL, templating strips it and no body is accepted.
      agg.record('/api/users/user@example.com?token=secret', 'GET', 200, 30);

      const s = agg.get('/api/users/:id', 'GET')!;
      const serialized = JSON.stringify(s);
      expect(serialized).not.toContain('user@example.com');
      expect(serialized).not.toContain('secret');
      expect(serialized).not.toContain('@');
    });
  });
});
