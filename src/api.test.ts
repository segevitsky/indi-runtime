import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { indi, interceptedResponses, reportedViolations } from './index.ts';

describe('indi.init() and indi.watch() API', () => {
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
  });

  describe('init sets global defaults', () => {
    it('should store defaults from init options', () => {
      indi.init({
        defaults: {
          maxResponseTime: 1000,
          expectedStatus: [200, 201],
          learningPeriod: 10,
          requiredThreshold: 0.9,
        },
      });

      const config = indi.getConfig();
      expect(config.defaults?.maxResponseTime).toBe(1000);
      expect(config.defaults?.expectedStatus).toEqual([200, 201]);
      expect(config.defaults?.learningPeriod).toBe(10);
      expect(config.defaults?.requiredThreshold).toBe(0.9);
    });

    it('should use defaults when watch does not specify options', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      );

      indi.init({
        defaults: {
          expectedStatus: [200, 201],
        },
      });
      indi.watch('/api/users');

      await fetch('/api/users');
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reportedViolations.length).toBeGreaterThan(0);
      expect(reportedViolations[0].type).toBe('unexpected_status');
    });
  });

  describe('no violations fire during learning period', () => {
    it('should not report schema violations during learning', async () => {
      indi.init();
      indi.watch('/api/users', { learningPeriod: 5 });

      // Send 4 responses (still learning)
      for (let i = 0; i < 4; i++) {
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify({ id: i, name: `User ${i}` }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await fetch('/api/users');
      }

      await new Promise((resolve) => setTimeout(resolve, 10));

      // No schema violations during learning
      const schemaViolations = reportedViolations.filter(
        (v) => v.type === 'schema_drift' || v.type === 'missing_field' || v.type === 'type_mismatch'
      );
      expect(schemaViolations).toHaveLength(0);
      expect(indi.isLearningComplete('/api/users', 'GET')).toBe(false);
    });

    it('should complete learning after learningPeriod responses', async () => {
      indi.init();
      indi.watch('/api/users', { learningPeriod: 3 });

      for (let i = 0; i < 3; i++) {
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify({ id: i }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await fetch('/api/users');
      }

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(indi.isLearningComplete('/api/users', 'GET')).toBe(true);
    });
  });

  describe('required fields trigger missing_field after learning', () => {
    it('should report missing required field after learning', async () => {
      indi.init();
      indi.watch('/api/users', { learningPeriod: 3 });

      // Learning phase: all responses have "id" and "name"
      for (let i = 0; i < 3; i++) {
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify({ id: i, name: `User ${i}` }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await fetch('/api/users');
      }

      await new Promise((resolve) => setTimeout(resolve, 10));
      reportedViolations.length = 0; // Clear any violations

      // After learning: response missing "name"
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 4 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reportedViolations.some((v) => v.type === 'missing_field' && v.path === 'name')).toBe(
        true
      );
    });
  });

  describe('optional fields do NOT trigger missing_field after learning', () => {
    it('should not report missing optional field', async () => {
      indi.init();
      indi.watch('/api/users', { learningPeriod: 10, requiredThreshold: 0.95 });

      // Learning phase: "nickname" only appears 50% of the time
      for (let i = 0; i < 10; i++) {
        const data: Record<string, unknown> = { id: i };
        if (i < 5) {
          data.nickname = `nick${i}`;
        }
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify(data), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await fetch('/api/users');
      }

      await new Promise((resolve) => setTimeout(resolve, 10));
      reportedViolations.length = 0;

      // After learning: response without nickname (should be fine - it's optional)
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 11 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');

      await new Promise((resolve) => setTimeout(resolve, 10));

      const missingFieldViolations = reportedViolations.filter(
        (v) => v.type === 'missing_field' && v.path === 'nickname'
      );
      expect(missingFieldViolations).toHaveLength(0);
    });
  });

  describe('type changes trigger violations for both required and optional fields', () => {
    it('should report type mismatch for required field', async () => {
      indi.init();
      indi.watch('/api/users', { learningPeriod: 3 });

      // Learning: id is always number
      for (let i = 0; i < 3; i++) {
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify({ id: i }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await fetch('/api/users');
      }

      await new Promise((resolve) => setTimeout(resolve, 10));
      reportedViolations.length = 0;

      // After learning: id is string
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'not-a-number' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reportedViolations.some((v) => v.type === 'type_mismatch' && v.path === 'id')).toBe(
        true
      );
    });

    it('should report type mismatch for optional field', async () => {
      indi.init();
      indi.watch('/api/users', { learningPeriod: 10 });

      // Learning: score is optional (50%), but when present it's a number
      for (let i = 0; i < 10; i++) {
        const data: Record<string, unknown> = { id: i };
        if (i < 5) {
          data.score = i * 10; // number
        }
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify(data), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await fetch('/api/users');
      }

      await new Promise((resolve) => setTimeout(resolve, 10));
      reportedViolations.length = 0;

      // After learning: score is string (wrong type)
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 11, score: 'high' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reportedViolations.some((v) => v.type === 'type_mismatch' && v.path === 'score')).toBe(
        true
      );
    });
  });

  describe('new unseen fields trigger schema_drift after learning', () => {
    it('should report schema drift for new field', async () => {
      indi.init();
      indi.watch('/api/users', { learningPeriod: 3 });

      // Learning: only "id" field
      for (let i = 0; i < 3; i++) {
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify({ id: i }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await fetch('/api/users');
      }

      await new Promise((resolve) => setTimeout(resolve, 10));
      reportedViolations.length = 0;

      // After learning: new field appears
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 4, newField: 'surprise' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(
        reportedViolations.some((v) => v.type === 'schema_drift' && v.path === 'newField')
      ).toBe(true);
    });
  });

  describe('custom learningPeriod and requiredThreshold', () => {
    it('should respect custom learningPeriod', async () => {
      indi.init();
      indi.watch('/api/users', { learningPeriod: 2 });

      // Only 2 responses needed to complete learning
      for (let i = 0; i < 2; i++) {
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify({ id: i }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await fetch('/api/users');
      }

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(indi.isLearningComplete('/api/users', 'GET')).toBe(true);
    });

    it('should respect custom requiredThreshold', async () => {
      indi.init();
      // 70% threshold means fields appearing 7/10 times are required
      indi.watch('/api/users', { learningPeriod: 10, requiredThreshold: 0.7 });

      // "maybeRequired" appears 80% of the time (should be required with 70% threshold)
      for (let i = 0; i < 10; i++) {
        const data: Record<string, unknown> = { id: i };
        if (i < 8) {
          data.maybeRequired = 'value';
        }
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify(data), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await fetch('/api/users');
      }

      await new Promise((resolve) => setTimeout(resolve, 10));
      reportedViolations.length = 0;

      // After learning: missing "maybeRequired" should trigger violation
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 11 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(
        reportedViolations.some((v) => v.type === 'missing_field' && v.path === 'maybeRequired')
      ).toBe(true);
    });

    it('should use global defaults when not specified per-watch', async () => {
      indi.init({
        defaults: {
          learningPeriod: 2,
          requiredThreshold: 0.5,
        },
      });
      indi.watch('/api/users');

      for (let i = 0; i < 2; i++) {
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify({ id: i }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await fetch('/api/users');
      }

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(indi.isLearningComplete('/api/users', 'GET')).toBe(true);
    });
  });

  describe('nested object validation', () => {
    it('should track nested fields during learning', async () => {
      indi.init();
      indi.watch('/api/users', { learningPeriod: 3 });

      for (let i = 0; i < 3; i++) {
        mockFetch.mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              user: { id: i, profile: { name: `User ${i}` } },
            }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }
          )
        );
        await fetch('/api/users');
      }

      await new Promise((resolve) => setTimeout(resolve, 10));

      const schemaInfo = indi.getSchemaInfo('/api/users', 'GET');
      expect(schemaInfo).not.toBeNull();
      expect(schemaInfo!.required).toContain('user');
    });

    it('should validate nested required fields after learning', async () => {
      indi.init();
      indi.watch('/api/users', { learningPeriod: 3 });

      for (let i = 0; i < 3; i++) {
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify({ user: { id: i, name: `User ${i}` } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await fetch('/api/users');
      }

      await new Promise((resolve) => setTimeout(resolve, 10));
      reportedViolations.length = 0;

      // Missing nested required field
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ user: { id: 4 } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(
        reportedViolations.some((v) => v.type === 'missing_field' && v.path === 'user.name')
      ).toBe(true);
    });
  });

  describe('getSchemaInfo', () => {
    it('should return null during learning', async () => {
      indi.init();
      indi.watch('/api/users', { learningPeriod: 5 });

      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(indi.getSchemaInfo('/api/users', 'GET')).toBeNull();
    });

    it('should return required and optional fields after learning', async () => {
      indi.init();
      indi.watch('/api/users', { learningPeriod: 10 });

      for (let i = 0; i < 10; i++) {
        const data: Record<string, unknown> = { id: i, name: `User ${i}` };
        if (i < 5) {
          data.optional = 'value';
        }
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify(data), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await fetch('/api/users');
      }

      await new Promise((resolve) => setTimeout(resolve, 10));

      const info = indi.getSchemaInfo('/api/users', 'GET');
      expect(info).not.toBeNull();
      expect(info!.required).toContain('id');
      expect(info!.required).toContain('name');
      expect(info!.optional).toContain('optional');
    });
  });

  describe('watch matches endpoints correctly', () => {
    it('should trigger validation for watched endpoint', async () => {
      indi.init();
      indi.watch('/api/users', { expectedStatus: [200], learningPeriod: 1 });

      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reportedViolations.some((v) => v.type === 'unexpected_status')).toBe(true);
    });

    it('should not validate unwatched endpoints', async () => {
      indi.init();
      indi.watch('/api/users', { expectedStatus: [200] });

      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/orders');

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reportedViolations).toHaveLength(0);
    });

    it('should support wildcard patterns', async () => {
      indi.init();
      indi.watch('/api/*', { expectedStatus: [200], learningPeriod: 1 });

      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users/123');

      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reportedViolations.some((v) => v.type === 'unexpected_status')).toBe(true);
    });
  });

  describe('watch with method filter', () => {
    it('should only validate matching method', async () => {
      indi.init();
      indi.watch('/api/users', { method: 'GET', expectedStatus: [200], learningPeriod: 1 });

      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users', { method: 'POST' });

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(reportedViolations).toHaveLength(0);

      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users', { method: 'GET' });

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(reportedViolations.some((v) => v.type === 'unexpected_status')).toBe(true);
    });
  });

  describe('unwatch', () => {
    it('should stop validating after unwatch', async () => {
      indi.init();
      indi.watch('/api/users', { expectedStatus: [200], learningPeriod: 1 });

      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(reportedViolations).toHaveLength(1);

      indi.unwatch('/api/users');

      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      );
      await fetch('/api/users');

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(reportedViolations).toHaveLength(1);
    });

    it('should clear learning state on unwatch', async () => {
      indi.init();
      indi.watch('/api/users', { learningPeriod: 5 });

      for (let i = 0; i < 5; i++) {
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify({ id: i }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        );
        await fetch('/api/users');
      }

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(indi.isLearningComplete('/api/users', 'GET')).toBe(true);

      indi.unwatch('/api/users');

      expect(indi.isLearningComplete('/api/users', 'GET')).toBe(false);
    });
  });
});
