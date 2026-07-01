import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { indi, interceptedResponses, reportedViolations, MAX_RETAINED_RECORDS } from './index.ts';

/**
 * M3.1 — the debug buffers must stay bounded so a long-lived production tab can't leak
 * memory by retaining every response/violation forever.
 */
describe('bounded debug buffers (M3.1)', () => {
  let mockFetch: ReturnType<typeof vi.fn>;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    mockFetch = vi.fn();
    globalThis.fetch = mockFetch;
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    indi.destroy();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('caps interceptedResponses at MAX_RETAINED_RECORDS', async () => {
    mockFetch.mockResolvedValue(
      new Response(JSON.stringify({ id: 1 }), { status: 200, headers: { 'content-type': 'application/json' } })
    );
    indi.init({});

    for (let i = 0; i < MAX_RETAINED_RECORDS + 50; i++) {
      await fetch(`/api/items/${i}`);
    }

    expect(interceptedResponses.length).toBe(MAX_RETAINED_RECORDS);
    // Endpoint stats still counted every call, despite the bounded buffer.
    expect(indi.getStats().find((s) => s.endpoint === '/api/items/:id')?.callCount).toBe(
      MAX_RETAINED_RECORDS + 50
    );
  });

  it('caps reportedViolations at MAX_RETAINED_RECORDS', async () => {
    mockFetch.mockResolvedValue(
      new Response(JSON.stringify({ id: 1 }), { status: 500, headers: { 'content-type': 'application/json' } })
    );
    indi.init({});
    indi.watch('/api/x', { expectedStatus: [200] }); // every 500 -> unexpected_status

    for (let i = 0; i < MAX_RETAINED_RECORDS + 30; i++) {
      await fetch('/api/x');
    }

    expect(reportedViolations.length).toBe(MAX_RETAINED_RECORDS);
  });

  it('retains the most recent records (oldest evicted)', async () => {
    let n = 0;
    mockFetch.mockImplementation(async () =>
      new Response(JSON.stringify({ n: n++ }), { status: 200, headers: { 'content-type': 'application/json' } })
    );
    indi.init({});

    for (let i = 0; i < MAX_RETAINED_RECORDS + 5; i++) {
      await fetch('/api/x');
    }

    // First retained body should be the 6th response (n=5), not the very first (n=0).
    expect((interceptedResponses[0].body as { n: number }).n).toBe(5);
  });
});
