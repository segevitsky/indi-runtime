import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { indi } from '../index.ts';

const STATS = 'https://api.test.com/endpoint_stats';
const SESS = 'https://api.test.com/session_traces';
const VIOL = 'https://api.test.com/violations';

// PII that must NEVER appear in any outbound payload.
const URL_ID = '55555';
const TOKEN = 'sk_live_secretToken123';
const EMAIL = 'leak@example.com';
const BODY_VALUE = '98765';

function bodiesTo(mock: ReturnType<typeof vi.fn>, url: string): string {
  return mock.mock.calls
    .filter((c) => c[0] === url)
    .map((c) => c[1].body)
    .join('\n');
}

describe('end-to-end privacy audit (M3.3)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (typeof url === 'string' && url.includes('/api/users')) {
        // App response: body itself carries PII.
        return new Response(JSON.stringify({ userId: BODY_VALUE, email: EMAIL }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    globalThis.fetch = fetchMock;
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    indi.destroy();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('leaks no PII via endpoint_stats or session_traces, and populates field_presence (values-free)', async () => {
    indi.init({ teamId: 't1', statsEndpoint: STATS, sessionEndpoint: SESS, remoteEndpoint: VIOL });
    indi.watch('/api/users/*', { learningPeriod: 1 });

    const piiUrl = `/api/users/${URL_ID}?token=${TOKEN}&who=${encodeURIComponent(EMAIL)}`;
    await fetch(piiUrl); // learn (locks schema)
    await fetch(piiUrl); // second hit

    indi.flushStats();
    indi.flushSessions();
    await new Promise((r) => setTimeout(r, 10));

    const stats = bodiesTo(fetchMock, STATS);
    const sessions = bodiesTo(fetchMock, SESS);
    const all = stats + '\n' + sessions;

    // Nothing identifiable escapes.
    for (const secret of [URL_ID, TOKEN, EMAIL, BODY_VALUE, '@example.com']) {
      expect(all).not.toContain(secret);
    }

    // Endpoint was templated.
    expect(stats).toContain('/api/users/:id');

    // field_presence is populated with field NAMES (not values).
    const statsRow = JSON.parse(bodiesTo(fetchMock, STATS).split('\n').filter(Boolean)[0])[0];
    expect(statsRow.field_presence).toBeTruthy();
    expect(Object.keys(statsRow.field_presence)).toEqual(expect.arrayContaining(['userId', 'email']));
    expect(JSON.stringify(statsRow.field_presence)).not.toContain(EMAIL);
  });
});

describe('Do-Not-Track disables journeys but keeps endpoint stats (M3.3)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 1 }), { status: 200, headers: { 'content-type': 'application/json' } })
    );
    globalThis.fetch = fetchMock;
    globalThis.sessionStorage.clear();
    Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
  });

  afterEach(() => {
    indi.destroy();
    globalThis.fetch = originalFetch;
    Object.defineProperty(navigator, 'doNotTrack', { value: undefined, configurable: true });
    vi.restoreAllMocks();
  });

  it('records no session trace and POSTs no session_traces, but still flushes endpoint_stats', async () => {
    indi.init({ teamId: 't1', statsEndpoint: STATS, sessionEndpoint: SESS });
    await fetch('/api/x/1');

    indi.flushStats();
    indi.flushSessions();
    await new Promise((r) => setTimeout(r, 10));

    expect(indi.getTrace()).toBeNull();
    expect(fetchMock.mock.calls.filter((c) => c[0] === SESS)).toHaveLength(0);
    expect(fetchMock.mock.calls.filter((c) => c[0] === STATS).length).toBeGreaterThan(0);
  });
});
