import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createSequenceRecorder } from '../analytics/sequence.ts';
import { createFlowRegistry } from '../analytics/flows.ts';
import {
  initSessionReporter,
  destroySessionReporter,
  flushSessions,
  isSessionReporterActive,
} from './session-reporter.ts';

const ENDPOINT = 'https://api.test.com/session_traces';

function lastBody(mock: ReturnType<typeof vi.fn>): any[] {
  const calls = mock.mock.calls.filter((c) => c[0] === ENDPOINT);
  return JSON.parse(calls[calls.length - 1][1].body);
}

describe('session-reporter', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 200 }));
  });

  afterEach(() => {
    destroySessionReporter();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function recorderWithJourney() {
    const rec = createSequenceRecorder({ now: () => 0 });
    rec.record('/api/search?q=secret', 'GET', 200, 180, 's1');
    rec.record('/api/products/12345', 'GET', 200, 40, 's1');
    rec.record('/api/checkout', 'POST', 500, 900, 's1');
    return rec;
  }

  it('reports a values-free trace row with the expected shape', () => {
    initSessionReporter({ apiKey: 'k', teamId: 'team-1', endpoint: ENDPOINT }, recorderWithJourney(), undefined, fetchMock);
    expect(isSessionReporterActive()).toBe(true);

    flushSessions();

    const rows = lastBody(fetchMock);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.team_id).toBe('team-1');
    expect(row.session_id).toBe('s1');
    expect(row.events.map((e: any) => e.step)).toEqual(['/api/search', '/api/products/:id', '/api/checkout']);

    const serialized = JSON.stringify(rows);
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('12345');
  });

  it('summarizes statuses across the trace', () => {
    initSessionReporter({ apiKey: 'k', endpoint: ENDPOINT }, recorderWithJourney(), undefined, fetchMock);
    flushSessions();
    expect(lastBody(fetchMock)[0].status_summary).toEqual({ '2xx': 2, '5xx': 1 });
  });

  it('computes flow tags from a defined flow', () => {
    const flows = createFlowRegistry();
    flows.define('checkout', ['/api/search', '/api/products/:id', '/api/checkout']);

    initSessionReporter({ apiKey: 'k', endpoint: ENDPOINT }, recorderWithJourney(), flows, fetchMock);
    flushSessions();

    expect(lastBody(fetchMock)[0].flow_tags).toEqual([
      { name: 'checkout', matched: true, converted: true },
    ]);
  });

  it('sends auth headers', () => {
    initSessionReporter({ apiKey: 'my-key', endpoint: ENDPOINT }, recorderWithJourney(), undefined, fetchMock);
    flushSessions();
    const call = fetchMock.mock.calls.find((c) => c[0] === ENDPOINT)!;
    expect(call[1].method).toBe('POST');
    expect(call[1].headers['Authorization']).toBe('Bearer my-key');
  });

  it('does not POST an empty trace', () => {
    const rec = createSequenceRecorder({ now: () => 0 }); // no events recorded
    initSessionReporter({ apiKey: 'k', endpoint: ENDPOINT }, rec, undefined, fetchMock);
    flushSessions();
    expect(fetchMock.mock.calls.filter((c) => c[0] === ENDPOINT)).toHaveLength(0);
  });

  it('flushes with keepalive on page hide', () => {
    initSessionReporter({ apiKey: 'k', endpoint: ENDPOINT }, recorderWithJourney(), undefined, fetchMock);
    globalThis.dispatchEvent(new Event('pagehide'));
    const call = fetchMock.mock.calls.find((c) => c[0] === ENDPOINT)!;
    expect(call).toBeDefined();
    expect(call[1].keepalive).toBe(true);
  });

  it('flushes automatically on the interval', () => {
    vi.useFakeTimers();
    initSessionReporter({ apiKey: 'k', endpoint: ENDPOINT, flushIntervalMs: 1000 }, recorderWithJourney(), undefined, fetchMock);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(fetchMock.mock.calls.filter((c) => c[0] === ENDPOINT).length).toBeGreaterThan(0);
  });

  it('swallows network failures', () => {
    fetchMock.mockRejectedValue(new Error('down'));
    initSessionReporter({ apiKey: 'k', endpoint: ENDPOINT }, recorderWithJourney(), undefined, fetchMock);
    expect(() => flushSessions()).not.toThrow();
  });

  it('deactivates on destroy', () => {
    initSessionReporter({ apiKey: 'k', endpoint: ENDPOINT }, recorderWithJourney(), undefined, fetchMock);
    destroySessionReporter();
    expect(isSessionReporterActive()).toBe(false);
  });
});
