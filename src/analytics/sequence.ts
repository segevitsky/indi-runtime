/**
 * Sequence recorder.
 *
 * Records the ordered, bounded, values-free trace of API calls within a session —
 * the raw material the server mines into user journeys, funnels, and drop-offs.
 * Each event holds only a templated endpoint, method, status, and timing — never a
 * URL with IDs, a query string, or a body.
 *
 * The recorder is driven by the session ID supplied per call (from the session
 * manager). A change in session ID starts a fresh trace; a null ID (journeys
 * disabled) records nothing.
 */
import type { PathRule } from './url-template.ts';
import { templatePath } from './url-template.ts';

export const DEFAULT_MAX_EVENTS_PER_SESSION = 200;

export interface SequenceEvent {
  /** Templated endpoint, e.g. `/api/checkout`. */
  step: string;
  method: string;
  status: number;
  /** Milliseconds since the session trace started. */
  tOffsetMs: number;
  /** Response time in ms. */
  durMs: number;
}

export interface SessionTrace {
  sessionId: string;
  startedAt: number;
  events: SequenceEvent[];
  /** Events dropped after the per-session cap was reached. */
  droppedEvents: number;
}

export interface SequenceRecorderOptions {
  rules?: PathRule[];
  maxEvents?: number;
  now?: () => number;
}

export interface SequenceRecorder {
  record(url: string, method: string, status: number, responseTime: number, sessionId: string | null): void;
  /** Current trace, or null if no active session. */
  getTrace(): SessionTrace | null;
  /** Return the current trace and clear its events (session continues). */
  takeTrace(): SessionTrace | null;
  clear(): void;
}

export function createSequenceRecorder(options: SequenceRecorderOptions = {}): SequenceRecorder {
  const rules = options.rules;
  const maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS_PER_SESSION;
  const now = options.now ?? (() => Date.now());

  let sessionId: string | null = null;
  let startedAt = 0;
  let events: SequenceEvent[] = [];
  let droppedEvents = 0;

  function startTrace(id: string, t: number): void {
    sessionId = id;
    startedAt = t;
    events = [];
    droppedEvents = 0;
  }

  function record(
    url: string,
    method: string,
    status: number,
    responseTime: number,
    incomingSessionId: string | null
  ): void {
    if (incomingSessionId === null) return; // journeys disabled — record nothing

    const t = now();
    if (incomingSessionId !== sessionId) {
      startTrace(incomingSessionId, t);
    }

    if (events.length >= maxEvents) {
      droppedEvents++;
      return;
    }

    events.push({
      step: templatePath(url, rules),
      method: method.toUpperCase(),
      status,
      tOffsetMs: t - startedAt,
      durMs: responseTime,
    });
  }

  function snapshot(): SessionTrace | null {
    if (sessionId === null) return null;
    return { sessionId, startedAt, events: [...events], droppedEvents };
  }

  return {
    record,
    getTrace: snapshot,
    takeTrace: () => {
      const trace = snapshot();
      events = [];
      droppedEvents = 0;
      return trace;
    },
    clear: () => {
      sessionId = null;
      startedAt = 0;
      events = [];
      droppedEvents = 0;
    },
  };
}
