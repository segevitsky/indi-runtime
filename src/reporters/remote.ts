import type { RemoteViolationReport, RemoteReporterConfig, SupabaseViolationRow } from '../types.ts';

const DEFAULT_BATCH_INTERVAL_MS = 1000;
const DEFAULT_MAX_BATCH_SIZE = 50;

let config: RemoteReporterConfig | null = null;
let batchQueue: RemoteViolationReport[] = [];
let batchTimer: ReturnType<typeof setTimeout> | null = null;
let originalFetch: typeof fetch | null = null;

export function initRemoteReporter(
  reporterConfig: RemoteReporterConfig,
  fetchFn?: typeof fetch
): void {
  config = {
    ...reporterConfig,
    batchIntervalMs: reporterConfig.batchIntervalMs ?? DEFAULT_BATCH_INTERVAL_MS,
    maxBatchSize: reporterConfig.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE,
  };
  // Store reference to original fetch (before patching) to avoid recursion
  originalFetch = fetchFn ?? globalThis.fetch?.bind(globalThis);
  batchQueue = [];
  if (batchTimer) {
    clearTimeout(batchTimer);
    batchTimer = null;
  }
}

export function destroyRemoteReporter(): void {
  if (batchTimer) {
    clearTimeout(batchTimer);
    batchTimer = null;
  }
  // Flush any remaining violations
  if (batchQueue.length > 0 && config) {
    flushBatch();
  }
  config = null;
  batchQueue = [];
  originalFetch = null;
}

export function reportViolationRemote(report: RemoteViolationReport): void {
  if (!config) {
    return;
  }

  batchQueue.push(report);

  // Check if we've hit max batch size
  if (batchQueue.length >= (config.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE)) {
    flushBatch();
    return;
  }

  // Start batch timer if not already running
  if (!batchTimer) {
    batchTimer = setTimeout(() => {
      flushBatch();
    }, config.batchIntervalMs ?? DEFAULT_BATCH_INTERVAL_MS);
  }
}

function flushBatch(): void {
  if (!config || batchQueue.length === 0) {
    return;
  }

  if (batchTimer) {
    clearTimeout(batchTimer);
    batchTimer = null;
  }

  const violations = [...batchQueue];
  batchQueue = [];

  sendBatch(violations);
}

function toSupabaseRow(report: RemoteViolationReport, teamId?: string): SupabaseViolationRow {
  // Use null instead of undefined so all objects have the same keys
  // (PostgREST requires consistent keys when batching)
  return {
    team_id: teamId ?? null,
    endpoint: report.endpoint,
    method: report.method,
    type: report.type,
    path: report.path || null,
    message: report.message,
    expected: report.expected ?? null,
    actual: report.actual ?? null,
    response_time: report.responseTime,
    status_code: report.statusCode,
  };
}

async function sendBatch(violations: RemoteViolationReport[]): Promise<void> {
  if (!config || !originalFetch) {
    return;
  }

  // Convert to Supabase row format
  const rows = violations.map((v) => toSupabaseRow(v, config!.teamId));

  try {
    const response = await originalFetch(config.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': config.apiKey,
        'Authorization': `Bearer ${config.apiKey}`,
        'Prefer': 'return=minimal', // Don't return the inserted rows
      },
      body: JSON.stringify(rows),
    });

    if (!response.ok) {
      // Log error for debugging but don't crash
      console.debug('[indi] Failed to send violations to remote:', response.status, await response.text().catch(() => ''));
    }
  } catch (error) {
    // Fail silently - don't crash the app
    console.debug('[indi] Failed to send violations to remote:', error);
  }
}

// For testing purposes
export function getPendingViolations(): RemoteViolationReport[] {
  return [...batchQueue];
}

export function isRemoteReporterActive(): boolean {
  return config !== null;
}

// Force flush for testing
export function forceFlush(): void {
  flushBatch();
}
