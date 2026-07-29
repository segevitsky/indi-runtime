import type { IndiConfig, WatchConfig, InterceptedResponse, Violation, ConfidenceSchema, LearningState, RemoteViolationReport } from './types.ts';
import { patchFetch, unpatchFetch, isPatched } from './interceptors/fetch.ts';
import { patchXHR, unpatchXHR, isXHRPatched } from './interceptors/xhr.ts';
import { validateResponseTime, validateStatus } from './schema/validator.ts';
import {
  createEmptySchema,
  observeResponse,
  getSchemaStats,
  DEFAULT_LEARNING_PERIOD,
  DEFAULT_REQUIRED_THRESHOLD,
} from './schema/confidence-learner.ts';
import { validateWithConfidence } from './schema/confidence-validator.ts';
import {
  initRemoteReporter,
  destroyRemoteReporter,
  reportViolationRemote,
  isRemoteReporterActive,
  forceFlush as forceFlushRemote,
} from './reporters/remote.ts';
import { templatePath } from './analytics/url-template.ts';
import { createAggregator, type Aggregator } from './analytics/aggregator.ts';
import { createSessionManager, isDoNotTrackEnabled, type SessionManager } from './analytics/session.ts';
import { createSequenceRecorder, type SequenceRecorder, type SessionTrace } from './analytics/sequence.ts';
import { createPendingRequestTracker, type PendingRequestTracker } from './analytics/pendingRequests.ts';
import { createFlowRegistry, type FlowRegistry } from './analytics/flows.ts';
import { getFieldPresence } from './analytics/presence.ts';
import {
  initStatsReporter,
  destroyStatsReporter,
  flushStats as flushStatsReporter,
} from './reporters/stats-reporter.ts';
import {
  initSessionReporter,
  destroySessionReporter,
  flushSessions as flushSessionsReporter,
} from './reporters/session-reporter.ts';
import type { EndpointStats } from './analytics/types.ts';

// Supabase configuration - hardcoded so users don't need to know it
const SUPABASE_ANON_KEY = 'sb_publishable_iBPK_t8lnmU4bFbwMxUQZw_6dhM6N21';
const SUPABASE_BASE_URL = 'https://odgbuevicaklqygbykos.supabase.co/rest/v1';
const DEFAULT_REMOTE_ENDPOINT = `${SUPABASE_BASE_URL}/violations`;
const DEFAULT_STATS_ENDPOINT = `${SUPABASE_BASE_URL}/endpoint_stats`;
const DEFAULT_SESSION_ENDPOINT = `${SUPABASE_BASE_URL}/session_traces`;

let config: IndiConfig = {};
const watchedEndpoints: Map<string, WatchConfig> = new Map();
const learningStates: Map<string, LearningState> = new Map();
let originalFetchRef: typeof fetch | null = null;

// Analytics engine (created on init, regardless of teamId so getStats/getTrace work locally).
let aggregator: Aggregator | null = null;
let sessionMgr: SessionManager | null = null;
let sequenceRec: SequenceRecorder | null = null;
let flowRegistry: FlowRegistry | null = null;
let pendingRequests: PendingRequestTracker | null = null;

// Bounded debug buffers. These retain the most recent records for inspection/testing;
// they are capped so a long-lived production tab can't leak memory by accumulating every
// response (which includes parsed bodies) forever.
export const MAX_RETAINED_RECORDS = 100;
export const interceptedResponses: InterceptedResponse[] = [];
export const reportedViolations: Violation[] = [];

function pushCapped<T>(arr: T[], item: T): void {
  arr.push(item);
  if (arr.length > MAX_RETAINED_RECORDS) arr.shift();
}

/**
 * Defensive redaction for outgoing violation report values. The validators today emit only
 * type tokens and numbers (safe), but this guards against any value that looks like real
 * data — long strings, anything with an "@", or objects — leaking PII to the dashboard.
 * Numbers/booleans/short type tokens (e.g. 'string', ['string','number']) pass through.
 */
function redactValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'number' || t === 'boolean') return value;
  if (t === 'string') {
    const s = value as string;
    return s.length > 40 || s.includes('@') ? '<redacted:string>' : s;
  }
  if (Array.isArray(value)) return value.map(redactValue);
  return '<redacted:object>';
}
export let sampledRequestCount = 0;
export let skippedRequestCount = 0;

// For testing - allows injecting a custom random function
let randomFn: () => number = Math.random;

function getEndpointKey(url: string, method: string): string {
  // Normalize URL by removing query params for schema matching
  let pathname: string;
  try {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      pathname = new URL(url).pathname;
    } else {
      pathname = url.split('?')[0];
    }
  } catch {
    pathname = url.split('?')[0];
  }
  return `${method}:${pathname}`;
}

function findWatchConfig(url: string, method: string): { config: WatchConfig; pattern: string } | null {
  for (const [pattern, watchConfig] of watchedEndpoints) {
    if (matchesEndpoint(url, pattern)) {
      if (watchConfig.method && watchConfig.method.toUpperCase() !== method.toUpperCase()) {
        continue;
      }
      return { config: watchConfig, pattern };
    }
  }
  return null;
}

function matchesEndpoint(url: string, pattern: string): boolean {
  let pathname: string;
  try {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      pathname = new URL(url).pathname;
    } else {
      pathname = url.split('?')[0];
    }
  } catch {
    pathname = url.split('?')[0];
  }

  if (pathname === pattern) {
    return true;
  }

  if (pattern.endsWith('*')) {
    const prefix = pattern.slice(0, -1);
    return pathname.startsWith(prefix);
  }

  return false;
}

function getEffectiveConfig(watchConfig: WatchConfig): {
  maxResponseTime?: number;
  expectedStatus?: number[];
  learningPeriod: number;
  requiredThreshold: number;
} {
  return {
    maxResponseTime: watchConfig.maxResponseTime ?? config.defaults?.maxResponseTime,
    expectedStatus: watchConfig.expectedStatus ?? config.defaults?.expectedStatus,
    learningPeriod: watchConfig.learningPeriod ?? config.defaults?.learningPeriod ?? DEFAULT_LEARNING_PERIOD,
    requiredThreshold: watchConfig.requiredThreshold ?? config.defaults?.requiredThreshold ?? DEFAULT_REQUIRED_THRESHOLD,
  };
}

function shouldSampleRequest(): boolean {
  const sampleRate = config.sampleRate ?? 1.0;
  if (sampleRate >= 1.0) return true;
  if (sampleRate <= 0) return false;
  return randomFn() < sampleRate;
}

function reportViolation(violation: Violation, response: InterceptedResponse): void {
  pushCapped(reportedViolations, violation);

  const colors: Record<string, string> = {
    slow_response: '#f59e0b',
    unexpected_status: '#ef4444',
    schema_drift: '#8b5cf6',
    missing_field: '#ef4444',
    type_mismatch: '#ef4444',
  };
  const color = colors[violation.type] || '#ef4444';
  const pathInfo = violation.path ? ` → %c${violation.path}%c` : '';
  const pathStyles = violation.path ? ['color: #f59e0b; font-weight: bold', 'color: inherit'] : [];

  console.warn(
    `[indi] %c${violation.type}%c${pathInfo} ${response.method} ${response.url}\n      ${violation.message}`,
    `color: ${color}; font-weight: bold`,
    'color: inherit',
    ...pathStyles
  );

  // Send to remote reporter if configured
  if (isRemoteReporterActive()) {
    const redact = config.redactValues ?? true;
    const remoteReport: RemoteViolationReport = {
      // Template the URL so raw IDs / query strings (potential PII) never leave the browser,
      // and so violations group consistently with endpoint stats.
      endpoint: redact ? templatePath(response.url, config.pathRules) : response.url,
      method: response.method,
      type: violation.type,
      path: violation.path,
      timestamp: Date.now(),
      expected: redact ? redactValue(violation.expected) : violation.expected,
      actual: redact ? redactValue(violation.actual) : violation.actual,
      message: violation.message,
      responseTime: response.responseTime,
      statusCode: response.status,
    };
    reportViolationRemote(remoteReport);
  }
}

/**
 * Field-presence for a templated endpoint, used to enrich endpoint-stats snapshots.
 * The learner keys states by raw pathname while the aggregator uses templated paths, so
 * we template the learner keys on lookup and match. Returns names/types/rates only — no
 * field values. Returns null until a schema for the endpoint has locked.
 */
function presenceForEndpoint(endpoint: string, method: string): Record<string, unknown> | null {
  for (const [key, state] of learningStates) {
    if (!state.schema.isLocked) continue;
    const idx = key.indexOf(':');
    const keyMethod = key.slice(0, idx);
    const rawPath = key.slice(idx + 1);
    if (
      keyMethod.toUpperCase() === method.toUpperCase() &&
      templatePath(rawPath, config.pathRules) === endpoint
    ) {
      return getFieldPresence(state.schema);
    }
  }
  return null;
}

/**
 * The raw frontend route/path the current call is firing from. Prefers the app-supplied route
 * pattern (config.getCurrentRoute); falls back to window.location.pathname. Returned raw — the
 * sequence recorder templates it (strips query/IDs) before storing.
 */
function currentPage(): string | null {
  const fromConfig = config.getCurrentRoute?.();
  if (fromConfig) return fromConfig;
  if (typeof window !== 'undefined' && window.location) return window.location.pathname;
  return null;
}

/** Requests still in flight when the tab closes/backgrounds will likely never reach
 * handleInterceptedResponse at all (the browser aborts them) — so this proactively records them as
 * abandoned rather than waiting for a completion that may never come. Status 0 is the sentinel for
 * "no response was ever observed." */
function sweepAbandonedRequests(): void {
  if (!pendingRequests || !sequenceRec) return;
  const entries = pendingRequests.sweepAbandoned();
  for (const entry of entries) {
    const sid = sessionMgr ? sessionMgr.touch() : null;
    sequenceRec.record(
      entry.url,
      entry.method,
      0,
      performance.now() - entry.startTime,
      sid,
      entry.page,
      true,
      entry.bodyHash
    );
  }
}

function onAbandonmentVisibilityChange(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    sweepAbandonedRequests();
  }
}

function handleInterceptedResponse(response: InterceptedResponse): void {
  pushCapped(interceptedResponses, response);

  // Analytics: record every intercepted response (templated, values-free). This is
  // independent of watch() and sampling so traffic counts reflect real volume.
  if (aggregator) {
    aggregator.record(response.url, response.method, response.status, response.responseTime);
  }
  if (sequenceRec) {
    const sid = sessionMgr ? sessionMgr.touch() : null;
    sequenceRec.record(
      response.url,
      response.method,
      response.status,
      response.responseTime,
      sid,
      response.page,
      response.abandoned,
      response.bodyHash
    );
  }

  const watchResult = findWatchConfig(response.url, response.method);

  if (!watchResult) {
    logResponse(response);
    return;
  }

  // Apply sampling - decide if this request should be validated
  if (!shouldSampleRequest()) {
    skippedRequestCount++;
    logResponse(response, '(skipped by sampling)');
    return;
  }
  sampledRequestCount++;

  const { config: watchConfig, pattern } = watchResult;
  const effectiveConfig = getEffectiveConfig(watchConfig);
  const endpointKey = getEndpointKey(response.url, response.method);

  // Check response time
  if (effectiveConfig.maxResponseTime !== undefined) {
    const violation = validateResponseTime(response.responseTime, effectiveConfig.maxResponseTime);
    if (violation) {
      reportViolation(violation, response);
    }
  }

  // Check status code
  if (effectiveConfig.expectedStatus !== undefined) {
    const violation = validateStatus(response.status, effectiveConfig.expectedStatus);
    if (violation) {
      reportViolation(violation, response);
    }
  }

  // Schema learning and validation (only for JSON responses)
  if (response.body !== null) {
    let state = learningStates.get(endpointKey);

    if (!state) {
      // Initialize learning state
      state = {
        schema: createEmptySchema(),
        learningPeriod: effectiveConfig.learningPeriod,
        requiredThreshold: effectiveConfig.requiredThreshold,
      };
      learningStates.set(endpointKey, state);
    }

    if (!state.schema.isLocked) {
      // Still in learning phase
      const { schema: updatedSchema, justLocked } = observeResponse(
        state.schema,
        response.body,
        state.learningPeriod,
        state.requiredThreshold
      );
      state.schema = updatedSchema;

      if (justLocked) {
        // Learning phase just completed
        const stats = getSchemaStats(state.schema);
        console.log(
          `[indi] %cSchema locked%c for ${pattern} — %c${stats.requiredFields.length} required%c, %c${stats.optionalFields.length} optional%c fields`,
          'color: #22c55e; font-weight: bold',
          'color: inherit',
          'color: #8b5cf6; font-weight: bold',
          'color: inherit',
          'color: #6b7280',
          'color: inherit'
        );
        logResponse(response, `(learning complete: ${state.schema.totalObservations}/${state.learningPeriod})`);
      } else {
        // Still learning
        console.log(
          `[indi] %cLearning%c ${pattern}... (%c${state.schema.totalObservations}/${state.learningPeriod}%c responses observed)`,
          'color: #0ea5e9; font-weight: bold',
          'color: inherit',
          'color: #8b5cf6; font-weight: bold',
          'color: inherit'
        );
        logResponse(response);
      }
    } else {
      // Schema is locked - validate
      const result = validateWithConfidence(response.body, state.schema);

      if (!result.valid) {
        for (const violation of result.violations) {
          reportViolation(violation, response);
        }
      }

      // Check for remote relearn request (non-blocking)
      if (config.teamId && originalFetchRef) {
        checkRemoteRelearn(endpointKey, response.url, response.method).catch(() => {});
      }

      logResponse(response);
    }
  } else {
    logResponse(response);
  }
}

async function checkRemoteRelearn(endpointKey: string, url: string, method: string): Promise<void> {
  if (!originalFetchRef || !config.teamId) return;

  // Normalize endpoint for matching (strip origin)
  let endpoint: string;
  try {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      endpoint = new URL(url).pathname;
    } else {
      endpoint = url.split('?')[0];
    }
  } catch {
    endpoint = url.split('?')[0];
  }

  const queryParams = new URLSearchParams({
    team_id: `eq.${config.teamId}`,
    endpoint: `eq.${endpoint}`,
    method: `eq.${method.toUpperCase()}`,
    relearn_requested: 'eq.true',
    select: 'id',
  });

  const res = await originalFetchRef(`${SUPABASE_BASE_URL}/indicators?${queryParams}`, {
    method: 'GET',
    headers: {
      'apikey': SUPABASE_ANON_KEY,
      'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
    },
  });

  const rows = await res.json();
  if (!Array.isArray(rows) || rows.length === 0) return;

  // Reset learning state
  learningStates.delete(endpointKey);

  // Set flag back to false
  await originalFetchRef(`${SUPABASE_BASE_URL}/indicators?id=eq.${rows[0].id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'apikey': SUPABASE_ANON_KEY,
      'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
      'Prefer': 'return=minimal',
    },
    body: JSON.stringify({ relearn_requested: false }),
  });

  console.log(
    `[indi] %cRe-learning started%c for ${method.toUpperCase()} ${endpoint}`,
    'color: #0ea5e9; font-weight: bold',
    'color: inherit'
  );
}

function logResponse(response: InterceptedResponse, suffix?: string): void {
  const suffixStr = suffix ? ` ${suffix}` : '';
  console.groupCollapsed(
    `[indi] %c${response.method}%c ${response.url} %c${response.status}%c ${response.responseTime.toFixed(0)}ms${suffixStr}`,
    'color: #8b5cf6; font-weight: bold',
    'color: inherit',
    response.status >= 400 ? 'color: #ef4444; font-weight: bold' : 'color: #22c55e; font-weight: bold',
    'color: #6b7280'
  );
  if (response.body !== null) {
    console.log(response.body);
  }
  console.groupEnd();
}

export const indi = {
  init(options: IndiConfig = {}): void {
    config = options;
    interceptedResponses.length = 0;
    reportedViolations.length = 0;
    learningStates.clear();
    watchedEndpoints.clear();
    sampledRequestCount = 0;
    skippedRequestCount = 0;
    randomFn = Math.random;

    // Store reference to original fetch before patching (for remote reporter)
    originalFetchRef = globalThis.fetch?.bind(globalThis) ?? null;

    // Build the analytics engine. Created even without a teamId so getStats()/getTrace()
    // and defineFlow() work locally; only the reporters require a teamId to flush.
    const rules = options.pathRules;
    const sessionsDisabled =
      (options.disableSessions ?? false) ||
      ((options.respectDoNotTrack ?? true) && isDoNotTrackEnabled());
    aggregator = createAggregator({ rules });
    sessionMgr = createSessionManager({ persist: options.persistSessions, disabled: sessionsDisabled });
    sequenceRec = createSequenceRecorder({ rules });
    flowRegistry = createFlowRegistry(rules);
    pendingRequests = createPendingRequestTracker();

    const interceptDeps = { getCurrentPage: currentPage, pendingRequests };
    patchFetch(handleInterceptedResponse, interceptDeps);
    patchXHR(handleInterceptedResponse, interceptDeps);

    if (typeof globalThis.addEventListener === 'function') {
      globalThis.addEventListener('pagehide', sweepAbandonedRequests);
      globalThis.addEventListener('visibilitychange', onAbandonmentVisibilityChange);
    }

    // Initialize reporters if teamId is provided
    if (options.teamId) {
      initRemoteReporter({
        apiKey: SUPABASE_ANON_KEY,
        teamId: options.teamId,
        endpoint: options.remoteEndpoint ?? DEFAULT_REMOTE_ENDPOINT,
      }, originalFetchRef ?? undefined);

      initStatsReporter({
        apiKey: SUPABASE_ANON_KEY,
        teamId: options.teamId,
        endpoint: options.statsEndpoint ?? DEFAULT_STATS_ENDPOINT,
        flushIntervalMs: options.analyticsFlushIntervalMs,
        getPresence: presenceForEndpoint,
      }, aggregator, originalFetchRef ?? undefined);

      initSessionReporter({
        apiKey: SUPABASE_ANON_KEY,
        teamId: options.teamId,
        endpoint: options.sessionEndpoint ?? DEFAULT_SESSION_ENDPOINT,
        flushIntervalMs: options.analyticsFlushIntervalMs,
      }, sequenceRec, flowRegistry, originalFetchRef ?? undefined);
    }
  },

  destroy(): void {
    destroyRemoteReporter();
    destroyStatsReporter();
    destroySessionReporter();
    unpatchFetch();
    unpatchXHR();
    if (typeof globalThis.removeEventListener === 'function') {
      globalThis.removeEventListener('pagehide', sweepAbandonedRequests);
      globalThis.removeEventListener('visibilitychange', onAbandonmentVisibilityChange);
    }
    config = {};
    watchedEndpoints.clear();
    learningStates.clear();
    interceptedResponses.length = 0;
    reportedViolations.length = 0;
    originalFetchRef = null;
    aggregator?.clear();
    aggregator = null;
    sequenceRec?.clear();
    sequenceRec = null;
    flowRegistry?.clear();
    flowRegistry = null;
    sessionMgr = null;
    pendingRequests = null;
    sampledRequestCount = 0;
    skippedRequestCount = 0;
    randomFn = Math.random;
  },

  watch(endpoint: string, options: WatchConfig = {}): void {
    watchedEndpoints.set(endpoint, options);

    // Register endpoint in indicators table if remote reporting is enabled
    if (config.teamId && originalFetchRef) {
      const method = options.method?.toUpperCase() ?? 'GET';
      const row = {
        team_id: config.teamId,
        endpoint,
        method,
        thresholds: {
          maxResponseTime: options.maxResponseTime ?? config.defaults?.maxResponseTime ?? null,
          expectedStatus: options.expectedStatus ?? config.defaults?.expectedStatus ?? null,
        },
      };

      originalFetchRef(`${SUPABASE_BASE_URL}/indicators?on_conflict=team_id,endpoint,method`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
          'Prefer': 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(row),
      }).catch(() => {
        // Fail silently - don't block watch functionality
      });
    }
  },

  unwatch(endpoint: string): void {
    watchedEndpoints.delete(endpoint);
    for (const key of learningStates.keys()) {
      if (key.includes(endpoint)) {
        learningStates.delete(key);
      }
    }
  },

  isInitialized(): boolean {
    return isPatched() && isXHRPatched();
  },

  getConfig(): IndiConfig {
    return { ...config };
  },

  getLearningState(endpoint: string, method: string = 'GET'): LearningState | undefined {
    return learningStates.get(getEndpointKey(endpoint, method));
  },

  getWatchedEndpoints(): string[] {
    return Array.from(watchedEndpoints.keys());
  },

  isLearningComplete(endpoint: string, method: string = 'GET'): boolean {
    const state = learningStates.get(getEndpointKey(endpoint, method));
    return state?.schema.isLocked ?? false;
  },

  getSchemaInfo(endpoint: string, method: string = 'GET'): { required: string[]; optional: string[] } | null {
    const state = learningStates.get(getEndpointKey(endpoint, method));
    if (!state || !state.schema.isLocked) {
      return null;
    }
    const stats = getSchemaStats(state.schema);
    return { required: stats.requiredFields, optional: stats.optionalFields };
  },

  flushRemoteReports(): void {
    forceFlushRemote();
  },

  isRemoteReportingEnabled(): boolean {
    return isRemoteReporterActive();
  },

  getSampleRate(): number {
    return config.sampleRate ?? 1.0;
  },

  getSamplingStats(): { sampled: number; skipped: number; total: number } {
    return {
      sampled: sampledRequestCount,
      skipped: skippedRequestCount,
      total: sampledRequestCount + skippedRequestCount,
    };
  },

  relearn(endpoint: string, method: string = 'GET'): void {
    const key = getEndpointKey(endpoint, method);
    learningStates.delete(key);
    console.log(
      `[indi] %cRe-learning started%c for ${method.toUpperCase()} ${endpoint}`,
      'color: #0ea5e9; font-weight: bold',
      'color: inherit'
    );
  },

  // --- Analytics / insights ---

  /** Define a named funnel for precise server-side tracking (hybrid flow model). */
  defineFlow(name: string, steps: string[], options?: { goal?: string }): void {
    flowRegistry?.define(name, steps, options);
  },

  /** Current per-endpoint analytics snapshot (templated, values-free). */
  getStats(): EndpointStats[] {
    return aggregator ? aggregator.getAll() : [];
  },

  /** Current session trace, or null if journeys are disabled / no session. */
  getTrace(): SessionTrace | null {
    return sequenceRec ? sequenceRec.getTrace() : null;
  },

  /** Force-flush endpoint stats to the dashboard. */
  flushStats(): void {
    flushStatsReporter();
  },

  /** Force-flush the current session trace to the dashboard. */
  flushSessions(): void {
    flushSessionsReporter();
  },

  // For testing only - allows injecting a deterministic random function
  _setRandomFn(fn: () => number): void {
    randomFn = fn;
  },
};

export type { IndiConfig, WatchConfig, InterceptedResponse, Violation, ConfidenceSchema, LearningState, RemoteViolationReport };
