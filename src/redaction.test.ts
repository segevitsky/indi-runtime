import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { indi } from './index.ts';

const REMOTE = 'https://api.test.com/violations';

/**
 * M3.2 — outgoing violation reports must not leak PII: the endpoint URL is templated
 * (no query strings / path IDs) and accidental data values are redacted, unless the
 * caller explicitly opts out.
 */
describe('violation report redaction (M3.2)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 2 }), { status: 500, headers: { 'content-type': 'application/json' } })
    );
    globalThis.fetch = fetchMock;
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    indi.destroy();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function postedViolationRows(): any[] {
    const post = fetchMock.mock.calls.filter((c) => c[0] === REMOTE);
    return post.flatMap((c) => JSON.parse(c[1].body));
  }

  it('templates the endpoint URL and strips query/PII by default', async () => {
    indi.init({ teamId: 't1', remoteEndpoint: REMOTE });
    indi.watch('/api/users/*', { expectedStatus: [200] });

    await fetch('/api/users/12345?email=alice@example.com'); // 500 -> unexpected_status
    await new Promise((r) => setTimeout(r, 10));
    indi.flushRemoteReports();
    await new Promise((r) => setTimeout(r, 10));

    const rows = postedViolationRows();
    expect(rows.length).toBeGreaterThan(0);
    const row = rows[0];
    expect(row.endpoint).toBe('/api/users/:id');
    const serialized = JSON.stringify(rows);
    expect(serialized).not.toContain('alice@example.com');
    expect(serialized).not.toContain('12345');
  });

  it('ships the raw URL when redactValues is disabled', async () => {
    indi.init({ teamId: 't1', remoteEndpoint: REMOTE, redactValues: false });
    indi.watch('/api/users/*', { expectedStatus: [200] });

    await fetch('/api/users/12345');
    await new Promise((r) => setTimeout(r, 10));
    indi.flushRemoteReports();
    await new Promise((r) => setTimeout(r, 10));

    expect(postedViolationRows()[0].endpoint).toContain('12345');
  });
});

describe('redactValue behavior (via type metadata preservation)', () => {
  // Indirectly asserted: legitimate type tokens must survive redaction so violations stay useful.
  let fetchMock: ReturnType<typeof vi.fn>;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    globalThis.sessionStorage.clear();
  });
  afterEach(() => {
    indi.destroy();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('preserves type-token expected/actual on a type_mismatch violation', async () => {
    // Learn a numeric "age", then send a string -> type_mismatch with type tokens.
    // Route by URL so the SDK's own Supabase calls don't pollute the app-call counter.
    let appCalls = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (typeof url === 'string' && url.includes('/api/p')) {
        appCalls++;
        const body = appCalls <= 1 ? { age: 30 } : { age: 'thirty' };
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      // Supabase / remote endpoints: respond OK with an empty array.
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    });

    indi.init({ teamId: 't1', remoteEndpoint: REMOTE });
    indi.watch('/api/p', { learningPeriod: 1 });

    await fetch('/api/p'); // learn
    await new Promise((r) => setTimeout(r, 10));
    await fetch('/api/p'); // violate
    await new Promise((r) => setTimeout(r, 10));
    indi.flushRemoteReports();
    await new Promise((r) => setTimeout(r, 10));

    const rows = fetchMock.mock.calls
      .filter((c) => c[0] === REMOTE)
      .flatMap((c) => JSON.parse(c[1].body))
      .filter((row: any) => row.type === 'type_mismatch');

    expect(rows.length).toBeGreaterThan(0);
    // Type tokens survive (not redacted away) so the violation remains diagnostic.
    expect(JSON.stringify(rows[0])).toContain('number');
  });
});
