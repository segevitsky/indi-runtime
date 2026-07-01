/**
 * Session-trace reporter.
 *
 * Flushes per-session API-call traces to Supabase — the raw material the server mines
 * into journeys, funnels, and drop-offs. Flushing on page unload is mandatory because
 * a session ends when the tab closes, so the final flush uses `keepalive: true`.
 * Long-lived sessions are also flushed periodically and on demand (e.g. when a trace
 * hits its event cap); the server merges rows by `session_id`.
 *
 * Traces are templated and values-free, and the reporter fails silently like the others.
 */
import type { SequenceRecorder, SequenceEvent } from '../analytics/sequence.ts';
import type { FlowRegistry, FlowTag } from '../analytics/flows.ts';

const DEFAULT_FLUSH_INTERVAL_MS = 60_000;

export interface SessionTraceRow {
  team_id: string | null;
  session_id: string;
  started_at: number;
  ended_at: number;
  events: SequenceEvent[];
  flow_tags: FlowTag[];
  status_summary: Record<string, number>;
}

export interface SessionReporterConfig {
  apiKey: string;
  teamId?: string;
  endpoint: string;
  flushIntervalMs?: number;
  now?: () => number;
}

let config: SessionReporterConfig | null = null;
let recorderRef: SequenceRecorder | null = null;
let flowsRef: FlowRegistry | null = null;
let flushTimer: ReturnType<typeof setInterval> | null = null;
let originalFetch: typeof fetch | null = null;
let unloadHandler: (() => void) | null = null;

function now(): number {
  return config?.now ? config.now() : Date.now();
}

function statusClass(status: number): string {
  if (status >= 200 && status < 300) return '2xx';
  if (status >= 300 && status < 400) return '3xx';
  if (status >= 400 && status < 500) return '4xx';
  if (status >= 500 && status < 600) return '5xx';
  return 'other';
}

function summarize(events: SequenceEvent[]): Record<string, number> {
  const summary: Record<string, number> = {};
  for (const e of events) {
    const c = statusClass(e.status);
    summary[c] = (summary[c] ?? 0) + 1;
  }
  return summary;
}

async function send(rows: SessionTraceRow[], keepalive: boolean): Promise<void> {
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
      console.debug('[indi] Failed to send session traces:', response.status);
    }
  } catch (error) {
    console.debug('[indi] Failed to send session traces:', error);
  }
}

/** Take the current trace and ship it (if it has any events). */
export function flushSessions(keepalive = false): void {
  if (!config || !recorderRef) return;
  const trace = recorderRef.takeTrace();
  if (!trace || trace.events.length === 0) return;

  const row: SessionTraceRow = {
    team_id: config.teamId ?? null,
    session_id: trace.sessionId,
    started_at: trace.startedAt,
    ended_at: now(),
    events: trace.events,
    flow_tags: flowsRef ? flowsRef.matchTrace(trace.events.map((e) => e.step)) : [],
    status_summary: summarize(trace.events),
  };
  send([row], keepalive);
}

export function initSessionReporter(
  reporterConfig: SessionReporterConfig,
  recorder: SequenceRecorder,
  flows?: FlowRegistry,
  fetchFn?: typeof fetch
): void {
  config = {
    ...reporterConfig,
    flushIntervalMs: reporterConfig.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS,
  };
  recorderRef = recorder;
  flowsRef = flows ?? null;
  originalFetch = fetchFn ?? globalThis.fetch?.bind(globalThis) ?? null;

  if (flushTimer) clearInterval(flushTimer);
  flushTimer = setInterval(() => flushSessions(false), config.flushIntervalMs);

  unloadHandler = () => flushSessions(true);
  if (typeof globalThis.addEventListener === 'function') {
    globalThis.addEventListener('pagehide', unloadHandler);
    globalThis.addEventListener('visibilitychange', onVisibilityChange);
  }
}

function onVisibilityChange(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    flushSessions(true);
  }
}

export function destroySessionReporter(): void {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  if (unloadHandler && typeof globalThis.removeEventListener === 'function') {
    globalThis.removeEventListener('pagehide', unloadHandler);
    globalThis.removeEventListener('visibilitychange', onVisibilityChange);
  }
  flushSessions(true);
  config = null;
  recorderRef = null;
  flowsRef = null;
  originalFetch = null;
  unloadHandler = null;
}

export function isSessionReporterActive(): boolean {
  return config !== null;
}
