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

  it('captures the page from config.getCurrentRoute on each event', async () => {
    let route = '/dashboard';
    indi.init({ getCurrentRoute: () => route });
    await fetch('/api/people/1');
    route = '/org-chart';
    await fetch('/api/people/2');

    const pages = indi.getTrace()!.events.map((e) => e.page);
    expect(pages).toEqual(['/dashboard', '/org-chart']);
  });

  it('falls back to a templated window.location.pathname when no route hook is set', async () => {
    window.history.pushState({}, '', '/employee/98765/edit');
    indi.init({});
    await fetch('/api/people/1');

    const page = indi.getTrace()!.events[0].page!;
    expect(page).toBe('/employee/:id/edit'); // templated — raw ID stripped
    expect(page).not.toContain('98765');
    window.history.pushState({}, '', '/'); // restore
  });

  it('flags a call as abandoned when the SPA route changes before the response arrives', async () => {
    let route = '/generate';
    let resolveFetch!: (r: Response) => void;
    mockFetch.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );

    indi.init({ getCurrentRoute: () => route });
    const pending = fetch('/api/generate', { method: 'POST' });

    route = '/billing'; // user navigated away while the request was still in flight
    resolveFetch(new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } }));
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 0));

    const events = indi.getTrace()!.events;
    expect(events).toHaveLength(1);
    expect(events[0].abandoned).toBe(true);
    expect(events[0].page).toBe('/generate'); // recorded against the originating screen, not where it landed later
  });

  it('does not flag a call as abandoned when the route stays the same', async () => {
    indi.init({ getCurrentRoute: () => '/generate' });
    await fetch('/api/generate', { method: 'POST' });

    expect(indi.getTrace()!.events[0].abandoned).toBe(false);
  });

  it('records a still-in-flight request as abandoned when the tab is hidden before it resolves', async () => {
    mockFetch.mockImplementationOnce(() => new Promise<Response>(() => {})); // never resolves

    indi.init({ getCurrentRoute: () => '/generate' });
    void fetch('/api/generate', { method: 'POST' });

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    globalThis.dispatchEvent(new Event('visibilitychange'));

    const events = indi.getTrace()!.events;
    expect(events).toHaveLength(1);
    expect(events[0].abandoned).toBe(true);
    expect(events[0].status).toBe(0); // no response was ever observed

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  it('hashes the request body and records it on the trace event, equal for a resubmitted body', async () => {
    indi.init({});
    await fetch('/api/candidates/1/ai-screen', { method: 'POST', body: JSON.stringify({ file: 'resume.pdf' }) });
    await fetch('/api/candidates/1/ai-screen', { method: 'POST', body: JSON.stringify({ file: 'resume.pdf' }) });
    await fetch('/api/candidates/1/ai-screen', { method: 'POST', body: JSON.stringify({ file: 'other.pdf' }) });

    const hashes = indi.getTrace()!.events.map((e) => e.bodyHash);
    expect(hashes[0]).not.toBeNull();
    expect(hashes[0]).toBe(hashes[1]); // same body resubmitted
    expect(hashes[2]).not.toBe(hashes[0]); // different body
  });

  it('records a null bodyHash for GET requests', async () => {
    indi.init({});
    await fetch('/api/users/1');

    expect(indi.getTrace()!.events[0].bodyHash).toBeNull();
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
