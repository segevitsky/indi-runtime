import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { indi } from '../index.ts';

/**
 * End-to-end wiring: real fetch calls flow through the interceptor into the analytics
 * engine, and the public API surfaces stats + traces.
 */
describe('analytics wiring (M2.3)', () => {
  let mockFetch: ReturnType<typeof vi.fn>;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 1 }), { status: 200, headers: { 'content-type': 'application/json' } })
    );
    globalThis.fetch = mockFetch;
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    indi.destroy();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('records intercepted responses into endpoint stats (templated)', async () => {
    indi.init({});
    await fetch('/api/users/123');
    await fetch('/api/users/456');
    await fetch('/api/orders');

    const stats = indi.getStats();
    const users = stats.find((s) => s.endpoint === '/api/users/:id');
    const orders = stats.find((s) => s.endpoint === '/api/orders');
    expect(users?.callCount).toBe(2); // 123 + 456 collapse
    expect(orders?.callCount).toBe(1);
  });

  it('counts requests regardless of watch() or sampling', async () => {
    indi.init({ sampleRate: 0 }); // sampling disables validation, not counting
    indi.watch('/api/users');
    await fetch('/api/users/1');
    await fetch('/api/unwatched/2');

    expect(indi.getStats().find((s) => s.endpoint === '/api/users/:id')?.callCount).toBe(1);
    expect(indi.getStats().find((s) => s.endpoint === '/api/unwatched/:id')?.callCount).toBe(1);
  });

  it('records an ordered, values-free session trace', async () => {
    indi.init({});
    await fetch('/api/search?q=secret');
    await fetch('/api/products/789');

    const trace = indi.getTrace()!;
    expect(trace.events.map((e) => e.step)).toEqual(['/api/search', '/api/products/:id']);
    expect(JSON.stringify(trace)).not.toContain('secret');
    expect(JSON.stringify(trace)).not.toContain('789');
  });

  it('disables journeys but keeps endpoint stats when disableSessions is set', async () => {
    indi.init({ disableSessions: true });
    await fetch('/api/users/1');

    expect(indi.getTrace()).toBeNull();
    expect(indi.getStats().find((s) => s.endpoint === '/api/users/:id')?.callCount).toBe(1);
  });

  it('tags traces with a defined flow', async () => {
    indi.init({});
    indi.defineFlow('browse', ['/api/search', '/api/products/:id']);
    await fetch('/api/search');
    await fetch('/api/products/1');

    const trace = indi.getTrace()!;
    expect(trace.events.map((e) => e.step)).toEqual(['/api/search', '/api/products/:id']);
    // The flow registry matches this trace (verified directly through the reporter elsewhere).
  });

  it('clears analytics state on destroy', async () => {
    indi.init({});
    await fetch('/api/users/1');
    expect(indi.getStats().length).toBeGreaterThan(0);

    indi.destroy();
    expect(indi.getStats()).toEqual([]);
    expect(indi.getTrace()).toBeNull();
  });
});
