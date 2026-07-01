/**
 * Endpoint-stats reporter.
 *
 * Periodically flushes the aggregator's per-endpoint snapshots to Supabase and on
 * page unload, then resets the aggregator so each window is summed server-side.
 *
 * Like the violation reporter, this fails silently — analytics must never throw into
 * the host app. It uses the ORIGINAL fetch captured before interception (to avoid
 * recursion) and `keepalive: true` on unload so the final flush survives the page
 * teardown. (We can't use `navigator.sendBeacon` here: it cannot set the `apikey` /
 * `Authorization` headers Supabase requires.)
 */
import type { Aggregator } from '../analytics/aggregator.ts';
import type { EndpointStats, EndpointStatsRow } from '../analytics/types.ts';

const DEFAULT_FLUSH_INTERVAL_MS = 30_000;

export interface StatsReporterConfig {
  apiKey: string;
  teamId?: string;
  endpoint: string;
  flushIntervalMs?: number;
  now?: () => number;
  /** Optional per-endpoint field-presence projection, supplied by the SDK wiring. */
  getPresence?: (endpoint: string, method: string) => Record<string, unknown> | null;
}

let config: StatsReporterConfig | null = null;
let aggregatorRef: Aggregator | null = null;
let flushTimer: ReturnType<typeof setInterval> | null = null;
let originalFetch: typeof fetch | null = null;
let unloadHandler: (() => void) | null = null;

function now(): number {
  return config?.now ? config.now() : Date.now();
}

function toRow(s: EndpointStats, teamId: string | undefined, windowEnd: number): EndpointStatsRow {
  return {
    team_id: teamId ?? null,
    endpoint: s.endpoint,
    method: s.method,
    window_start: s.windowStart,
    window_end: windowEnd,
    call_count: s.callCount,
    status_2xx: s.statusClasses['2xx'],
    status_3xx: s.statusClasses['3xx'],
    status_4xx: s.statusClasses['4xx'],
    status_5xx: s.statusClasses['5xx'],
    status_other: s.statusClasses.other,
    latency_buckets: s.latencyBuckets,
    latency_sum: s.latencySum,
    latency_max: s.latencyMax,
    duplicate_count: s.duplicateCount,
    field_presence: config?.getPresence?.(s.endpoint, s.method) ?? null,
  };
}

async function send(rows: EndpointStatsRow[], keepalive: boolean): Promise<void> {
  if (!config || !originalFetch) return;
  try {
    const response = await originalFetch(config.endpoint, {
      method: 'POST',
      keepalive,
      headers: {
        'Content-Type': 'application/json',
        apikey: config.apiKey,
        Authorization: `Bearer ${config.apiKey}`,
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(rows),
    });
    if (!response.ok) {
      console.debug('[indi] Failed to send endpoint stats:', response.status);
    }
  } catch (error) {
    console.debug('[indi] Failed to send endpoint stats:', error);
  }
}

/** Snapshot the aggregator, reset its window, and ship the rows. */
export function flushStats(keepalive = false): void {
  if (!config || !aggregatorRef) return;
  const all = aggregatorRef.getAll();
  if (all.length === 0) return;

  const windowEnd = now();
  const rows = all.map((s) => toRow(s, config!.teamId, windowEnd));
  aggregatorRef.clear(); // reset counters; server sums windows
  send(rows, keepalive);
}

export function initStatsReporter(
  reporterConfig: StatsReporterConfig,
  aggregator: Aggregator,
  fetchFn?: typeof fetch
): void {
  config = { ...reporterConfig, flushIntervalMs: reporterConfig.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS };
  aggregatorRef = aggregator;
  originalFetch = fetchFn ?? globalThis.fetch?.bind(globalThis) ?? null;

  if (flushTimer) clearInterval(flushTimer);
  flushTimer = setInterval(() => flushStats(false), config.flushIntervalMs);

  // Final flush on page hide / unload, with keepalive so it survives teardown.
  unloadHandler = () => flushStats(true);
  if (typeof globalThis.addEventListener === 'function') {
    globalThis.addEventListener('pagehide', unloadHandler);
    globalThis.addEventListener('visibilitychange', onVisibilityChange);
  }
}

function onVisibilityChange(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    flushStats(true);
  }
}

export function destroyStatsReporter(): void {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  if (unloadHandler && typeof globalThis.removeEventListener === 'function') {
    globalThis.removeEventListener('pagehide', unloadHandler);
    globalThis.removeEventListener('visibilitychange', onVisibilityChange);
  }
  // Flush whatever remains before tearing down.
  flushStats(true);
  config = null;
  aggregatorRef = null;
  originalFetch = null;
  unloadHandler = null;
}

export function isStatsReporterActive(): boolean {
  return config !== null;
}
