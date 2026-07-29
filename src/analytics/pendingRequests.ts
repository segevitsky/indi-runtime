/**
 * Tracks requests that are currently in flight — the piece of state abandonment detection needs
 * that a single fetch/xhr closure can't provide on its own: a global unload listener has no way to
 * see "what's still pending" unless something outside those closures is tracking it.
 *
 * Bounded the same way the aggregator's duplicate-signature cache is (`aggregator.ts`,
 * `recentSignatures`): a FIFO cap so a page that never stops issuing requests can't grow this
 * without limit.
 */

export interface PendingRequestEntry {
  url: string;
  method: string;
  page: string | null;
  startTime: number;
  bodyHash: string | null;
}

interface TrackedEntry extends PendingRequestEntry {
  /** Set once `sweepAbandoned()` has reported this entry — guards against reporting the same
   * still-pending request twice across repeated visibilitychange events, and tells a later
   * `complete()` (the original request unexpectedly did resolve after all) to skip re-recording it. */
  reported: boolean;
}

export interface PendingRequestTracker {
  /** Call at request start. Returns a token to pass to `complete()` later. */
  start(url: string, method: string, page: string | null, startTime: number, bodyHash: string | null): symbol;
  /** Call at request completion. Returns undefined if the token is unknown (evicted). Returns
   * `alreadyReportedAbandoned: true` if this request was already swept as abandoned — the caller
   * should skip recording it again. */
  complete(token: symbol): { alreadyReportedAbandoned: boolean } | undefined;
  /** Call on pagehide/visibilitychange. Returns every still-pending, not-yet-reported entry and
   * marks each reported (not deleted — a late-resolving promise's `complete()` still needs to find
   * it to avoid a double record). */
  sweepAbandoned(): PendingRequestEntry[];
}

export const DEFAULT_MAX_PENDING_REQUESTS = 256;

export function createPendingRequestTracker(options: { maxPending?: number } = {}): PendingRequestTracker {
  const maxPending = options.maxPending ?? DEFAULT_MAX_PENDING_REQUESTS;
  const pending = new Map<symbol, TrackedEntry>();

  function start(
    url: string,
    method: string,
    page: string | null,
    startTime: number,
    bodyHash: string | null
  ): symbol {
    const token = Symbol('pending-request');
    if (pending.size >= maxPending) {
      const oldest = pending.keys().next().value;
      if (oldest !== undefined) pending.delete(oldest);
    }
    pending.set(token, { url, method, page, startTime, bodyHash, reported: false });
    return token;
  }

  function complete(token: symbol): { alreadyReportedAbandoned: boolean } | undefined {
    const entry = pending.get(token);
    if (!entry) return undefined;
    pending.delete(token);
    return { alreadyReportedAbandoned: entry.reported };
  }

  function sweepAbandoned(): PendingRequestEntry[] {
    const results: PendingRequestEntry[] = [];
    for (const entry of pending.values()) {
      if (entry.reported) continue;
      entry.reported = true;
      results.push({
        url: entry.url,
        method: entry.method,
        page: entry.page,
        startTime: entry.startTime,
        bodyHash: entry.bodyHash,
      });
    }
    return results;
  }

  return { start, complete, sweepAbandoned };
}
