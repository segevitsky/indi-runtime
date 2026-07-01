import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createAggregator } from '../analytics/aggregator.ts';
import {
  initStatsReporter,
  destroyStatsReporter,
  flushStats,
  isStatsReporterActive,
} from './stats-reporter.ts';

const ENDPOINT = 'https://api.test.com/endpoint_stats';

function lastBody(mock: ReturnType<typeof vi.fn>): any[] {
  const calls = mock.mock.calls.filter((c) => c[0] === ENDPOINT);
  return JSON.parse(calls[calls.length - 1][1].body);
}

describe('stats-reporter', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 200 }));
  });

  afterEach(() => {
    destroyStatsReporter();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('activates and reports the row shape, values-free', () => {
    const agg = createAggregator();
    agg.record('/api/users/12345?token=secret', 'GET', 200, 40);
    agg.record('/api/users/67890', 'GET', 500, 120);

    initStatsReporter({ apiKey: 'k', teamId: 'team-1', endpoint: ENDPOINT }, agg, fetchMock);
    expect(isStatsReporterActive()).toBe(true);

    flushStats();

    const rows = lastBody(fetchMock);
    expect(rows).toHaveLength(1); // both calls collapse to /api/users/:id
    const row = rows[0];
    expect(row).toMatchObject({
      team_id: 'team-1',
      endpoint: '/api/users/:id',
      method: 'GET',
      call_count: 2,
      status_2xx: 1,
      status_5xx: 1,
    });
    expect(Array.isArray(row.latency_buckets)).toBe(true);

    const serialized = JSON.stringify(rows);
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('12345');
  });

  it('sends auth headers and POSTs', () => {
    const agg = createAggregator();
    agg.record('/api/x', 'GET', 200, 10);
    initStatsReporter({ apiKey: 'my-key', endpoint: ENDPOINT }, agg, fetchMock);

    flushStats();

    const call = fetchMock.mock.calls.find((c) => c[0] === ENDPOINT)!;
    expect(call[1].method).toBe('POST');
    expect(call[1].headers['Authorization']).toBe('Bearer my-key');
    expect(call[1].headers['apikey']).toBe('my-key');
  });

  it('resets the aggregator window after a flush', () => {
    const agg = createAggregator();
    agg.record('/api/x', 'GET', 200, 10);
    initStatsReporter({ apiKey: 'k', endpoint: ENDPOINT }, agg, fetchMock);

    flushStats();
    expect(agg.getAll()).toHaveLength(0); // counters reset
  });

  it('does not POST when there is nothing to flush', () => {
    const agg = createAggregator();
    initStatsReporter({ apiKey: 'k', endpoint: ENDPOINT }, agg, fetchMock);
    flushStats();
    expect(fetchMock.mock.calls.filter((c) => c[0] === ENDPOINT)).toHaveLength(0);
  });

  it('flushes automatically on the interval', () => {
    vi.useFakeTimers();
    const agg = createAggregator();
    agg.record('/api/x', 'GET', 200, 10);
    initStatsReporter({ apiKey: 'k', endpoint: ENDPOINT, flushIntervalMs: 1000 }, agg, fetchMock);

    expect(fetchMock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(fetchMock.mock.calls.filter((c) => c[0] === ENDPOINT).length).toBeGreaterThan(0);
  });

  it('flushes with keepalive on page hide (pagehide)', () => {
    const agg = createAggregator();
    agg.record('/api/x', 'GET', 200, 10);
    initStatsReporter({ apiKey: 'k', endpoint: ENDPOINT }, agg, fetchMock);

    globalThis.dispatchEvent(new Event('pagehide'));

    const call = fetchMock.mock.calls.find((c) => c[0] === ENDPOINT)!;
    expect(call).toBeDefined();
    expect(call[1].keepalive).toBe(true);
  });

  it('swallows network failures without throwing', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));
    const agg = createAggregator();
    agg.record('/api/x', 'GET', 200, 10);
    initStatsReporter({ apiKey: 'k', endpoint: ENDPOINT }, agg, fetchMock);

    expect(() => flushStats()).not.toThrow();
    await Promise.resolve();
  });

  it('deactivates on destroy', () => {
    const agg = createAggregator();
    initStatsReporter({ apiKey: 'k', endpoint: ENDPOINT }, agg, fetchMock);
    destroyStatsReporter();
    expect(isStatsReporterActive()).toBe(false);
  });
});
