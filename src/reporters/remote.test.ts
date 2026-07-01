import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  initRemoteReporter,
  destroyRemoteReporter,
  reportViolationRemote,
  getPendingViolations,
  isRemoteReporterActive,
  forceFlush,
} from './remote.ts';
import type { RemoteViolationReport, SupabaseViolationRow } from '../types.ts';

describe('Remote Reporter', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
    destroyRemoteReporter();
  });

  afterEach(() => {
    destroyRemoteReporter();
    vi.restoreAllMocks();
  });

  function createTestReport(overrides: Partial<RemoteViolationReport> = {}): RemoteViolationReport {
    return {
      endpoint: '/api/users',
      method: 'GET',
      type: 'schema_drift',
      path: 'newField',
      timestamp: Date.now(),
      expected: undefined,
      actual: 'string',
      message: 'New field was not seen during learning',
      responseTime: 150,
      statusCode: 200,
      ...overrides,
    };
  }

  describe('initialization', () => {
    it('should not be active before initialization', () => {
      expect(isRemoteReporterActive()).toBe(false);
    });

    it('should be active after initialization', () => {
      initRemoteReporter({
        apiKey: 'test-api-key',
        endpoint: 'https://api.test.com/violations',
      }, mockFetch);

      expect(isRemoteReporterActive()).toBe(true);
    });

    it('should not be active after destroy', () => {
      initRemoteReporter({
        apiKey: 'test-api-key',
        endpoint: 'https://api.test.com/violations',
      }, mockFetch);

      destroyRemoteReporter();

      expect(isRemoteReporterActive()).toBe(false);
    });
  });

  describe('violations are POSTed to endpoint', () => {
    it('should POST violation to configured endpoint', async () => {
      initRemoteReporter({
        apiKey: 'test-api-key',
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 10,
      }, mockFetch);

      reportViolationRemote(createTestReport());

      // Wait for batch timer
      await new Promise((r) => setTimeout(r, 50));

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.test.com/violations',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
            'apikey': 'test-api-key',
            'Authorization': 'Bearer test-api-key',
          }),
        })
      );
    });

    it('should include violation in POST body as Supabase row format', async () => {
      initRemoteReporter({
        apiKey: 'test-api-key',
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 10,
      }, mockFetch);

      const report = createTestReport({ type: 'missing_field', path: 'email' });
      reportViolationRemote(report);

      await new Promise((r) => setTimeout(r, 50));

      const callArgs = mockFetch.mock.calls[0];
      const body: SupabaseViolationRow[] = JSON.parse(callArgs[1].body);

      // Body is now an array of rows (Supabase format)
      expect(body).toHaveLength(1);
      expect(body[0].type).toBe('missing_field');
      expect(body[0].path).toBe('email');
    });
  });

  describe('report includes all required fields in Supabase format', () => {
    it('should include all required fields in Supabase row format', async () => {
      initRemoteReporter({
        apiKey: 'test-api-key',
        teamId: 'team-123',
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 10,
      }, mockFetch);

      const report = createTestReport({
        endpoint: '/api/orders',
        method: 'POST',
        type: 'type_mismatch',
        path: 'total',
        timestamp: 1700000000000,
        expected: 'number',
        actual: 'string',
        message: 'Expected number, got string',
        responseTime: 234,
        statusCode: 200,
      });

      reportViolationRemote(report);
      await new Promise((r) => setTimeout(r, 50));

      const callArgs = mockFetch.mock.calls[0];
      const body: SupabaseViolationRow[] = JSON.parse(callArgs[1].body);
      const row = body[0];

      // Supabase column names (snake_case)
      expect(row.team_id).toBe('team-123');
      expect(row.endpoint).toBe('/api/orders');
      expect(row.method).toBe('POST');
      expect(row.type).toBe('type_mismatch');
      expect(row.path).toBe('total');
      expect(row.expected).toBe('number');
      expect(row.actual).toBe('string');
      expect(row.message).toBe('Expected number, got string');
      expect(row.response_time).toBe(234);
      expect(row.status_code).toBe(200);
    });
  });

  describe('failed POST does not crash the app', () => {
    it('should handle network errors gracefully', async () => {
      const failingFetch = vi.fn().mockRejectedValue(new Error('Network error'));

      initRemoteReporter({
        apiKey: 'test-api-key',
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 10,
      }, failingFetch);

      // Should not throw
      expect(() => {
        reportViolationRemote(createTestReport());
      }).not.toThrow();

      // Wait for batch and verify no error is thrown
      await new Promise((r) => setTimeout(r, 50));

      expect(failingFetch).toHaveBeenCalled();
    });

    it('should handle 500 response gracefully', async () => {
      const errorFetch = vi.fn().mockResolvedValue(new Response('error', { status: 500 }));

      initRemoteReporter({
        apiKey: 'test-api-key',
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 10,
      }, errorFetch);

      expect(() => {
        reportViolationRemote(createTestReport());
      }).not.toThrow();

      await new Promise((r) => setTimeout(r, 50));

      expect(errorFetch).toHaveBeenCalled();
    });

    it('should continue accepting violations after failed POST', async () => {
      const failingFetch = vi.fn()
        .mockRejectedValueOnce(new Error('Network error'))
        .mockResolvedValue(new Response('ok', { status: 200 }));

      initRemoteReporter({
        apiKey: 'test-api-key',
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 10,
      }, failingFetch);

      // First report - will fail
      reportViolationRemote(createTestReport());
      await new Promise((r) => setTimeout(r, 50));

      // Second report - should still work
      reportViolationRemote(createTestReport({ type: 'missing_field' }));
      await new Promise((r) => setTimeout(r, 50));

      expect(failingFetch).toHaveBeenCalledTimes(2);
    });
  });

  describe('batching works', () => {
    it('should batch multiple violations together', async () => {
      initRemoteReporter({
        apiKey: 'test-api-key',
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 100,
      }, mockFetch);

      // Add multiple violations quickly
      reportViolationRemote(createTestReport({ path: 'field1' }));
      reportViolationRemote(createTestReport({ path: 'field2' }));
      reportViolationRemote(createTestReport({ path: 'field3' }));

      // Should not have sent yet
      expect(mockFetch).not.toHaveBeenCalled();

      // Wait for batch timer
      await new Promise((r) => setTimeout(r, 150));

      // Should have sent exactly one POST with all violations
      expect(mockFetch).toHaveBeenCalledTimes(1);

      const callArgs = mockFetch.mock.calls[0];
      const body: SupabaseViolationRow[] = JSON.parse(callArgs[1].body);

      expect(body).toHaveLength(3);
      expect(body.map((v) => v.path)).toEqual(['field1', 'field2', 'field3']);
    });

    it('should flush immediately when max batch size is reached', async () => {
      initRemoteReporter({
        apiKey: 'test-api-key',
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 10000, // Long timer
        maxBatchSize: 3,
      }, mockFetch);

      reportViolationRemote(createTestReport({ path: 'field1' }));
      reportViolationRemote(createTestReport({ path: 'field2' }));

      // Not at max yet
      expect(mockFetch).not.toHaveBeenCalled();

      // This should trigger immediate flush
      reportViolationRemote(createTestReport({ path: 'field3' }));

      // Small delay to let async complete
      await new Promise((r) => setTimeout(r, 10));

      expect(mockFetch).toHaveBeenCalledTimes(1);

      const body: SupabaseViolationRow[] = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body).toHaveLength(3);
    });

    it('should not send empty batches', async () => {
      initRemoteReporter({
        apiKey: 'test-api-key',
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 10,
      }, mockFetch);

      // Just wait without adding violations
      await new Promise((r) => setTimeout(r, 50));

      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('should flush on forceFlush', async () => {
      initRemoteReporter({
        apiKey: 'test-api-key',
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 10000, // Long timer
      }, mockFetch);

      reportViolationRemote(createTestReport());

      forceFlush();

      await new Promise((r) => setTimeout(r, 10));

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should flush remaining violations on destroy', async () => {
      initRemoteReporter({
        apiKey: 'test-api-key',
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 10000, // Long timer
      }, mockFetch);

      reportViolationRemote(createTestReport());

      destroyRemoteReporter();

      await new Promise((r) => setTimeout(r, 10));

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('getPendingViolations', () => {
    it('should return pending violations before flush', () => {
      initRemoteReporter({
        apiKey: 'test-api-key',
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 10000,
      }, mockFetch);

      reportViolationRemote(createTestReport({ path: 'field1' }));
      reportViolationRemote(createTestReport({ path: 'field2' }));

      const pending = getPendingViolations();
      expect(pending).toHaveLength(2);
      expect(pending[0].path).toBe('field1');
      expect(pending[1].path).toBe('field2');
    });

    it('should return empty array after flush', async () => {
      initRemoteReporter({
        apiKey: 'test-api-key',
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 10,
      }, mockFetch);

      reportViolationRemote(createTestReport());

      await new Promise((r) => setTimeout(r, 50));

      expect(getPendingViolations()).toHaveLength(0);
    });
  });

  describe('no reporting when not initialized', () => {
    it('should not throw when reporting without init', () => {
      expect(() => {
        reportViolationRemote(createTestReport());
      }).not.toThrow();
    });

    it('should not have pending violations when not initialized', () => {
      reportViolationRemote(createTestReport());
      expect(getPendingViolations()).toHaveLength(0);
    });
  });

  describe('teamId support', () => {
    it('should include teamId in Supabase rows', async () => {
      initRemoteReporter({
        apiKey: 'test-api-key',
        teamId: 'my-team-uuid',
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 10,
      }, mockFetch);

      reportViolationRemote(createTestReport());
      await new Promise((r) => setTimeout(r, 50));

      const body: SupabaseViolationRow[] = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body[0].team_id).toBe('my-team-uuid');
    });

    it('should handle missing teamId', async () => {
      initRemoteReporter({
        apiKey: 'test-api-key',
        // No teamId
        endpoint: 'https://api.test.com/violations',
        batchIntervalMs: 10,
      }, mockFetch);

      reportViolationRemote(createTestReport());
      await new Promise((r) => setTimeout(r, 50));

      const body: SupabaseViolationRow[] = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body[0].team_id).toBeNull(); // null instead of undefined for consistent keys
    });
  });
});
