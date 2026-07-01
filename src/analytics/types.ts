import type { PathRule } from './url-template.ts';

/** HTTP status grouped into classes for compact aggregation. */
export type StatusClass = '2xx' | '3xx' | '4xx' | '5xx' | 'other';

export type StatusCounts = Record<StatusClass, number>;

/**
 * Bounded per-endpoint statistics. Holds only numeric aggregates plus the
 * templated endpoint/method — never any response body values. This is the
 * structural guarantee behind "values-free": there is no field here that can
 * carry PII.
 */
export interface EndpointStats {
  /** Templated path, e.g. `/api/users/:id`. */
  endpoint: string;
  method: string;
  callCount: number;
  statusClasses: StatusCounts;
  /** Counts per latency bucket; index-aligned with the histogram bounds (+1 overflow bucket). */
  latencyBuckets: number[];
  latencySum: number;
  latencyMax: number;
  /** Likely-wasteful repeat calls within the duplicate window (populated in M1.3). */
  duplicateCount: number;
  windowStart: number;
  lastSeen: number;
}

/**
 * Flat, values-free row shipped to Supabase per endpoint per flush window.
 * Percentiles are computed server-side from `latency_buckets`.
 */
export interface EndpointStatsRow {
  team_id: string | null;
  endpoint: string;
  method: string;
  window_start: number;
  window_end: number;
  call_count: number;
  status_2xx: number;
  status_3xx: number;
  status_4xx: number;
  status_5xx: number;
  status_other: number;
  latency_buckets: number[];
  latency_sum: number;
  latency_max: number;
  duplicate_count: number;
  field_presence: Record<string, unknown> | null;
}

export interface AggregatorOptions {
  /** Max distinct endpoints tracked before LRU eviction. */
  maxEndpoints?: number;
  /** App-specific URL templating rules. */
  rules?: PathRule[];
  /** Injectable clock for deterministic tests. */
  now?: () => number;
  /** A repeat of the same request line within this many ms counts as a duplicate. */
  duplicateWindowMs?: number;
  /** Max recent request signatures retained for duplicate detection (FIFO). */
  maxSignatures?: number;
}
