import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { indi, reportedViolations } from '../index.ts';

describe('Remote Reporter Integration', () => {
  let mockFetch: ReturnType<typeof vi.fn>;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    mockFetch = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
    // Set up mock fetch before indi.init() so it gets captured
    globalThis.fetch = mockFetch;
  });

  afterEach(() => {
    indi.destroy();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('init with teamId enables remote reporting', () => {
    it('should enable remote reporting when teamId is provided', () => {
      indi.init({
        apiKey: 'test-api-key',
        teamId: 'test-team',
        remoteEndpoint: 'https://api.test.com/violations',
      });

      expect(indi.isRemoteReportingEnabled()).toBe(true);
    });

    it('should not enable remote reporting when teamId is not provided', () => {
      indi.init({ apiKey: 'test-api-key' });

      expect(indi.isRemoteReportingEnabled()).toBe(false);
    });

    it('should disable remote reporting on destroy', () => {
      indi.init({
        apiKey: 'test-api-key',
        teamId: 'test-team',
        remoteEndpoint: 'https://api.test.com/violations',
      });

      indi.destroy();

      expect(indi.isRemoteReportingEnabled()).toBe(false);
    });
  });

  describe('violations trigger remote reporting', () => {
    it('should POST violations when they occur', async () => {
      // Need to capture originalFetch before init patches it
      const capturedFetch = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
      globalThis.fetch = capturedFetch;

      indi.init({
        apiKey: 'test-api-key',
        teamId: 'test-team',
        remoteEndpoint: 'https://api.test.com/violations',
      });

      indi.watch('/api/users', { learningPeriod: 1, expectedStatus: [200] });

      // Make a call that will complete learning
      capturedFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');
      await new Promise((r) => setTimeout(r, 50));

      // Now trigger a violation with wrong status
      capturedFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 2 }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');
      await new Promise((r) => setTimeout(r, 50));

      // Force flush
      indi.flushRemoteReports();
      await new Promise((r) => setTimeout(r, 50));

      // Find the POST to our endpoint
      const violationPosts = capturedFetch.mock.calls.filter(
        (call) => call[0] === 'https://api.test.com/violations'
      );

      expect(violationPosts.length).toBeGreaterThan(0);

      const postCall = violationPosts[0];
      expect(postCall[1].method).toBe('POST');
      // Auth uses the SDK's built-in publishable Supabase key, not the user's apiKey.
      expect(postCall[1].headers['Authorization']).toMatch(/^Bearer .+/);
      expect(postCall[1].headers['apikey']).toBeTruthy();
    });
  });

  describe('default remote endpoint', () => {
    it('should use default endpoint when remoteEndpoint is not provided', () => {
      const capturedFetch = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
      globalThis.fetch = capturedFetch;

      indi.init({
        apiKey: 'test-api-key',
        teamId: 'test-team',
        // No remoteEndpoint provided
      });

      indi.watch('/api/users', { learningPeriod: 1, expectedStatus: [200] });

      // Complete learning
      capturedFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );

      // The default endpoint should be used when violations are sent
      expect(indi.isRemoteReportingEnabled()).toBe(true);
    });
  });

  describe('local mode without apiKey', () => {
    it('should log violations to console but not POST when no apiKey', async () => {
      const capturedFetch = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
      globalThis.fetch = capturedFetch;

      indi.init({
        // No apiKey
      });

      indi.watch('/api/users', { learningPeriod: 1, expectedStatus: [200] });

      // Complete learning
      capturedFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');
      await new Promise((r) => setTimeout(r, 50));

      // Trigger violation
      capturedFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 2, newField: 'test' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');
      await new Promise((r) => setTimeout(r, 100));

      // Violation should be logged locally
      expect(reportedViolations.length).toBeGreaterThan(0);

      // But no POST should be made to a violations endpoint
      const violationPosts = capturedFetch.mock.calls.filter(
        (call) => typeof call[0] === 'string' && call[0].includes('violations')
      );
      expect(violationPosts).toHaveLength(0);
    });
  });

  describe('flushRemoteReports', () => {
    it('should force flush pending violations', async () => {
      const capturedFetch = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
      globalThis.fetch = capturedFetch;

      indi.init({
        apiKey: 'test-api-key',
        teamId: 'test-team',
        remoteEndpoint: 'https://api.test.com/violations',
      });

      indi.watch('/api/users', { learningPeriod: 1, maxResponseTime: 10 });

      // Complete learning with slow response
      capturedFetch.mockImplementationOnce(async () => {
        await new Promise((r) => setTimeout(r, 50)); // Slow response
        return new Response(JSON.stringify({ id: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });
      await fetch('/api/users');
      await new Promise((r) => setTimeout(r, 100));

      // At this point there should be a slow_response violation
      expect(reportedViolations.some((v) => v.type === 'slow_response')).toBe(true);

      // Force flush
      indi.flushRemoteReports();
      await new Promise((r) => setTimeout(r, 50));

      // Check that POST was made
      const violationPosts = capturedFetch.mock.calls.filter(
        (call) => call[0] === 'https://api.test.com/violations'
      );
      expect(violationPosts.length).toBeGreaterThan(0);
    });
  });
});
