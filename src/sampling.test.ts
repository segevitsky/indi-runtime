import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { indi, interceptedResponses, reportedViolations } from './index.ts';

describe('Sampling', () => {
  let mockFetch: ReturnType<typeof vi.fn>;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    mockFetch = vi.fn();
    globalThis.fetch = mockFetch;
  });

  afterEach(() => {
    indi.destroy();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function setupMockResponse(body: object = { id: 1 }) {
    mockFetch.mockResolvedValue(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
  }

  describe('sampleRate 1.0 checks all requests', () => {
    it('should validate all requests with default sampleRate', async () => {
      indi.init({});
      indi.watch('/api/users', { learningPeriod: 1 });

      setupMockResponse();

      // Make 10 fetch calls
      for (let i = 0; i < 10; i++) {
        await fetch('/api/users');
      }
      await new Promise((r) => setTimeout(r, 50));

      const stats = indi.getSamplingStats();
      expect(stats.sampled).toBe(10);
      expect(stats.skipped).toBe(0);
      expect(stats.total).toBe(10);
    });

    it('should validate all requests with sampleRate 1.0', async () => {
      indi.init({ sampleRate: 1.0 });
      indi.watch('/api/users', { learningPeriod: 1 });

      setupMockResponse();

      for (let i = 0; i < 10; i++) {
        await fetch('/api/users');
      }
      await new Promise((r) => setTimeout(r, 50));

      const stats = indi.getSamplingStats();
      expect(stats.sampled).toBe(10);
      expect(stats.skipped).toBe(0);
    });
  });

  describe('sampleRate 0.1 checks ~10% of requests', () => {
    it('should validate approximately 10% of requests', async () => {
      indi.init({ sampleRate: 0.1 });
      indi.watch('/api/users', { learningPeriod: 1 });

      // Use deterministic "random" that returns values 0.0, 0.1, 0.2, etc.
      let callCount = 0;
      indi._setRandomFn(() => {
        const value = (callCount % 10) / 10; // Returns 0.0, 0.1, 0.2, ..., 0.9
        callCount++;
        return value;
      });

      setupMockResponse();

      // Make 100 fetch calls
      for (let i = 0; i < 100; i++) {
        await fetch('/api/users');
      }
      await new Promise((r) => setTimeout(r, 50));

      const stats = indi.getSamplingStats();
      // With sampleRate 0.1, values < 0.1 are sampled
      // That's only 0.0 out of each 10, so 10 out of 100
      expect(stats.sampled).toBe(10);
      expect(stats.skipped).toBe(90);
    });

    it('should handle statistical variance with real random', async () => {
      indi.init({ sampleRate: 0.1 });
      indi.watch('/api/users', { learningPeriod: 1 });

      setupMockResponse();

      // Make 1000 fetch calls
      for (let i = 0; i < 1000; i++) {
        await fetch('/api/users');
      }
      await new Promise((r) => setTimeout(r, 100));

      const stats = indi.getSamplingStats();
      // With 10% sampling on 1000 requests, expect ~100 sampled
      // Allow for statistical variance (50-150 range)
      expect(stats.sampled).toBeGreaterThanOrEqual(50);
      expect(stats.sampled).toBeLessThanOrEqual(150);
      expect(stats.total).toBe(1000);
    });
  });

  describe('sampleRate 0 checks nothing', () => {
    it('should not validate any requests with sampleRate 0', async () => {
      indi.init({ sampleRate: 0 });
      indi.watch('/api/users', { learningPeriod: 1 });

      setupMockResponse();

      for (let i = 0; i < 100; i++) {
        await fetch('/api/users');
      }
      await new Promise((r) => setTimeout(r, 50));

      const stats = indi.getSamplingStats();
      expect(stats.sampled).toBe(0);
      expect(stats.skipped).toBe(100);
    });

    it('should not report violations with sampleRate 0', async () => {
      indi.init({ sampleRate: 0 });
      indi.watch('/api/users', { learningPeriod: 1, expectedStatus: [200] });

      // Response that would normally trigger a violation
      mockFetch.mockResolvedValue(
        new Response(JSON.stringify({ id: 1 }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      );

      await fetch('/api/users');
      await new Promise((r) => setTimeout(r, 50));

      expect(reportedViolations).toHaveLength(0);
    });
  });

  describe('sampleRate applies per-request, not per-endpoint', () => {
    it('should sample each request independently', async () => {
      indi.init({ sampleRate: 0.5 });
      indi.watch('/api/users', { learningPeriod: 1 });
      indi.watch('/api/orders', { learningPeriod: 1 });

      // Use alternating random values
      let callCount = 0;
      indi._setRandomFn(() => {
        const value = callCount % 2 === 0 ? 0.3 : 0.7; // Alternates: sample, skip, sample, skip...
        callCount++;
        return value;
      });

      setupMockResponse();

      // Make requests to both endpoints
      await fetch('/api/users');
      await fetch('/api/orders');
      await fetch('/api/users');
      await fetch('/api/orders');
      await new Promise((r) => setTimeout(r, 50));

      const stats = indi.getSamplingStats();
      // Every other request should be sampled (0.3 < 0.5, 0.7 >= 0.5)
      expect(stats.sampled).toBe(2);
      expect(stats.skipped).toBe(2);
    });

    it('should not share sampling state between endpoints', async () => {
      indi.init({ sampleRate: 0.5 });
      indi.watch('/api/users', { learningPeriod: 1 });
      indi.watch('/api/orders', { learningPeriod: 1 });

      // Random values that would sample all /api/users but skip all /api/orders
      // if sharing state, but won't if independent
      const randomValues = [0.2, 0.8, 0.2, 0.8]; // sample, skip, sample, skip
      let idx = 0;
      indi._setRandomFn(() => randomValues[idx++]);

      setupMockResponse();

      await fetch('/api/users'); // 0.2 < 0.5 -> sampled
      await fetch('/api/orders'); // 0.8 >= 0.5 -> skipped
      await fetch('/api/users'); // 0.2 < 0.5 -> sampled
      await fetch('/api/orders'); // 0.8 >= 0.5 -> skipped
      await new Promise((r) => setTimeout(r, 50));

      const stats = indi.getSamplingStats();
      expect(stats.sampled).toBe(2);
      expect(stats.skipped).toBe(2);
    });
  });

  describe('getSampleRate', () => {
    it('should return default sampleRate when not set', () => {
      indi.init({});
      expect(indi.getSampleRate()).toBe(1.0);
    });

    it('should return configured sampleRate', () => {
      indi.init({ sampleRate: 0.25 });
      expect(indi.getSampleRate()).toBe(0.25);
    });
  });

  describe('getSamplingStats', () => {
    it('should return zero counts before any requests', () => {
      indi.init({});
      const stats = indi.getSamplingStats();
      expect(stats.sampled).toBe(0);
      expect(stats.skipped).toBe(0);
      expect(stats.total).toBe(0);
    });

    it('should reset counts on init', async () => {
      indi.init({ sampleRate: 0.5 });
      indi.watch('/api/users', { learningPeriod: 1 });

      indi._setRandomFn(() => 0.3);
      setupMockResponse();

      await fetch('/api/users');
      await new Promise((r) => setTimeout(r, 50));

      expect(indi.getSamplingStats().sampled).toBe(1);

      // Re-init should reset
      indi.init({});
      expect(indi.getSamplingStats().sampled).toBe(0);
    });
  });

  describe('sampling does not affect unwatched endpoints', () => {
    it('should not count unwatched requests in sampling stats', async () => {
      indi.init({ sampleRate: 0.5 });
      indi.watch('/api/users', { learningPeriod: 1 });
      // Note: /api/orders is not watched

      setupMockResponse();

      await fetch('/api/users'); // watched, will be counted
      await fetch('/api/orders'); // not watched, not counted
      await fetch('/api/orders'); // not watched, not counted
      await new Promise((r) => setTimeout(r, 50));

      // Only watched endpoints are counted in sampling stats
      const stats = indi.getSamplingStats();
      expect(stats.total).toBe(1); // Only /api/users
    });
  });

  describe('sampling with violations', () => {
    it('should only report violations for sampled requests', async () => {
      indi.init({ sampleRate: 0.5 });
      indi.watch('/api/users', { learningPeriod: 1, expectedStatus: [200] });

      // First: sample (will learn), second: skip, third: sample (will violate)
      const randomValues = [0.2, 0.8, 0.2];
      let idx = 0;
      indi._setRandomFn(() => randomValues[idx++]);

      // First call - sampled, completes learning
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');
      await new Promise((r) => setTimeout(r, 50));

      // Second call - skipped (would violate but won't be checked)
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 2 }), {
          status: 500, // Would be a violation
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');
      await new Promise((r) => setTimeout(r, 50));

      expect(reportedViolations).toHaveLength(0); // Skipped, no violation

      // Third call - sampled, will violate
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 3 }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');
      await new Promise((r) => setTimeout(r, 50));

      expect(reportedViolations).toHaveLength(1);
      expect(reportedViolations[0].type).toBe('unexpected_status');
    });
  });

  describe('edge cases', () => {
    it('should handle sampleRate > 1 as 1.0', async () => {
      indi.init({ sampleRate: 2.0 });
      indi.watch('/api/users', { learningPeriod: 1 });

      setupMockResponse();

      for (let i = 0; i < 10; i++) {
        await fetch('/api/users');
      }
      await new Promise((r) => setTimeout(r, 50));

      const stats = indi.getSamplingStats();
      expect(stats.sampled).toBe(10);
      expect(stats.skipped).toBe(0);
    });

    it('should handle negative sampleRate as 0', async () => {
      indi.init({ sampleRate: -0.5 });
      indi.watch('/api/users', { learningPeriod: 1 });

      setupMockResponse();

      for (let i = 0; i < 10; i++) {
        await fetch('/api/users');
      }
      await new Promise((r) => setTimeout(r, 50));

      const stats = indi.getSamplingStats();
      expect(stats.sampled).toBe(0);
      expect(stats.skipped).toBe(10);
    });
  });
});
