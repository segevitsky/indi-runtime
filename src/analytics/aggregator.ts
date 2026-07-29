/**
 * Endpoint aggregator.
 *
 * Maintains bounded, values-free per-endpoint statistics: call counts, status
 * classes, and a fixed-bucket latency histogram. Memory is bounded two ways:
 *   - a fixed set of latency buckets (no per-call timing arrays), and
 *   - an LRU cap on the number of distinct endpoints tracked.
 *
 * Only `(url, method, status, responseTime)` ever enters here — never a response
 * body — so no field can carry PII.
 *
 * Duplicate-detection match rule (locked spec): HTTP method + normalized URL + sorted query
 * params. Query param values are hashed (djb2, non-cryptographic) into the in-memory signature
 * used only for the duplicate-window comparison below — never stored beyond the bounded FIFO
 * cache, never transmitted, and never part of `EndpointStats` (which stays grouped by templated
 * endpoint + method only, unaffected — query-param-level granularity belongs in duplicate
 * detection, not endpoint aggregation). Body-hash matching for non-GET requests is a known,
 * deliberate gap: it needs request-body capture, which this SDK doesn't currently read (only
 * response bodies are read, for schema learning) — a larger, separate change, not silently
 * dropped from the spec.
 *
 * This module's `duplicateCount` is the bug-level signal only (this file's `duplicateWindowMs`,
 * default 1000ms). Polling auto-detection and the accidental/rage-retrigger/iterative
 * classification of within-session repeats are computed entirely server-side (indi-web,
 * src/journeys/pollingAndClassification.ts) from the ordered session trace this SDK already
 * ships — no SDK-side changes were needed for either, since the trace already carries the exact
 * per-event timing (tOffsetMs/durMs) both features are built on.
 */
import type { AggregatorOptions, EndpointStats, StatusClass, StatusCounts } from './types.ts';
import { templatePath } from './url-template.ts';

/** Sorted `key=value&...` query string (values included, for signature purposes only — never
 * stored or transmitted beyond the immediate hash below), or '' if there's no query string. */
function extractSortedQuery(url: string): string {
  const queryStart = url.indexOf('?');
  if (queryStart === -1) return '';
  const queryString = url.slice(queryStart + 1).split('#')[0];
  if (!queryString) return '';
  try {
    const params = new URLSearchParams(queryString);
    return Array.from(params.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('&');
  } catch {
    return '';
  }
}

/** Simple, fast, non-cryptographic string hash (djb2) — compresses a normalized query string into
 * a short signature component. Not a security primitive; only needs to detect equality. Exported
 * for reuse by body-hash.ts, which needs the exact same equality-only hashing for request bodies. */
export function hashString(s: string): string {
  let hash = 5381;
  for (let i = 0; i < s.length; i++) {
    hash = (hash * 33) ^ s.charCodeAt(i);
  }
  return (hash >>> 0).toString(36);
}

/** Upper bounds (ms) for the latency histogram. A trailing overflow bucket catches the rest. */
export const LATENCY_BUCKET_BOUNDS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000] as const;
const BUCKET_COUNT = LATENCY_BUCKET_BOUNDS.length + 1; // +1 overflow

export const DEFAULT_MAX_ENDPOINTS = 500;
export const DEFAULT_DUPLICATE_WINDOW_MS = 1000;
export const DEFAULT_MAX_SIGNATURES = 256;

function classifyStatus(status: number): StatusClass {
  if (status >= 200 && status < 300) return '2xx';
  if (status >= 300 && status < 400) return '3xx';
  if (status >= 400 && status < 500) return '4xx';
  if (status >= 500 && status < 600) return '5xx';
  return 'other';
}

function emptyStatusCounts(): StatusCounts {
  return { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, other: 0 };
}

/** Index of the latency bucket a timing falls into. */
function bucketIndex(responseTime: number): number {
  for (let i = 0; i < LATENCY_BUCKET_BOUNDS.length; i++) {
    if (responseTime <= LATENCY_BUCKET_BOUNDS[i]) return i;
  }
  return LATENCY_BUCKET_BOUNDS.length; // overflow bucket
}

export interface Aggregator {
  /** Record one intercepted response. Values-free: no body is accepted. */
  record(url: string, method: string, status: number, responseTime: number): void;
  get(endpoint: string, method: string): EndpointStats | undefined;
  getAll(): EndpointStats[];
  /** Endpoints dropped via LRU eviction since the last clear. */
  droppedEndpoints(): number;
  clear(): void;
  /** Test-only: number of request signatures currently retained for duplicate detection. */
  _signatureCount(): number;
}

export function createAggregator(options: AggregatorOptions = {}): Aggregator {
  const maxEndpoints = options.maxEndpoints ?? DEFAULT_MAX_ENDPOINTS;
  const rules = options.rules;
  const now = options.now ?? (() => Date.now());
  const duplicateWindowMs = options.duplicateWindowMs ?? DEFAULT_DUPLICATE_WINDOW_MS;
  const maxSignatures = options.maxSignatures ?? DEFAULT_MAX_SIGNATURES;

  // Insertion order is maintained as LRU: on each touch we delete + re-set so the
  // most-recently-seen key moves to the end; eviction removes the first (oldest) key.
  const stats = new Map<string, EndpointStats>();
  let dropped = 0;

  // Bounded FIFO of recent request signatures -> last-seen timestamp, for duplicate detection.
  // Insertion order = FIFO; updating an existing key keeps its position.
  const recentSignatures = new Map<string, number>();

  function keyFor(endpoint: string, method: string): string {
    return `${method.toUpperCase()} ${endpoint}`;
  }

  /** Returns true if this exact request line recurred within the duplicate window. */
  function checkDuplicate(signature: string, t: number): boolean {
    const prev = recentSignatures.get(signature);
    const isDuplicate = prev !== undefined && t - prev <= duplicateWindowMs;

    if (!recentSignatures.has(signature) && recentSignatures.size >= maxSignatures) {
      const oldest = recentSignatures.keys().next().value;
      if (oldest !== undefined) recentSignatures.delete(oldest);
    }
    recentSignatures.set(signature, t);
    return isDuplicate;
  }

  function record(url: string, method: string, status: number, responseTime: number): void {
    const endpoint = templatePath(url, rules);
    const upperMethod = method.toUpperCase();
    const key = keyFor(endpoint, upperMethod);
    const t = now();
    // Duplicate detection is more specific than endpoint aggregation: two calls to the same
    // endpoint with different query params aren't the same request, even though they group into
    // the same EndpointStats row. `key` (used for stats below) intentionally stays coarse.
    const querySignature = hashString(extractSortedQuery(url));
    const duplicateSignature = querySignature ? `${key}?${querySignature}` : key;
    const isDuplicate = checkDuplicate(duplicateSignature, t);

    let entry = stats.get(key);
    if (entry) {
      // Move to end (most-recently-used).
      stats.delete(key);
    } else {
      // New endpoint — enforce the cap before inserting.
      if (stats.size >= maxEndpoints) {
        const oldest = stats.keys().next().value;
        if (oldest !== undefined) {
          stats.delete(oldest);
          dropped++;
        }
      }
      entry = {
        endpoint,
        method: upperMethod,
        callCount: 0,
        statusClasses: emptyStatusCounts(),
        latencyBuckets: new Array(BUCKET_COUNT).fill(0),
        latencySum: 0,
        latencyMax: 0,
        duplicateCount: 0,
        windowStart: t,
        lastSeen: t,
      };
    }

    entry.callCount++;
    entry.statusClasses[classifyStatus(status)]++;
    entry.latencyBuckets[bucketIndex(responseTime)]++;
    entry.latencySum += responseTime;
    if (responseTime > entry.latencyMax) entry.latencyMax = responseTime;
    if (isDuplicate) entry.duplicateCount++;
    entry.lastSeen = t;

    stats.set(key, entry);
  }

  return {
    record,
    get: (endpoint, method) => stats.get(keyFor(endpoint, method.toUpperCase())),
    getAll: () => Array.from(stats.values()),
    droppedEndpoints: () => dropped,
    clear: () => {
      stats.clear();
      recentSignatures.clear();
      dropped = 0;
    },
    _signatureCount: () => recentSignatures.size,
  };
}

/**
 * Estimate a percentile latency (ms) from a histogram. Returns the upper edge of
 * the bucket where the cumulative count crosses the target; the overflow bucket
 * resolves to the observed max rather than Infinity.
 */
export function estimatePercentile(stats: EndpointStats, p: number): number {
  if (stats.callCount === 0) return 0;
  const target = Math.ceil(p * stats.callCount);
  let cumulative = 0;
  for (let i = 0; i < stats.latencyBuckets.length; i++) {
    cumulative += stats.latencyBuckets[i];
    if (cumulative >= target) {
      return i < LATENCY_BUCKET_BOUNDS.length ? LATENCY_BUCKET_BOUNDS[i] : stats.latencyMax;
    }
  }
  return stats.latencyMax;
}
