import { describe, it, expect } from 'vitest';
import { createPendingRequestTracker } from './pendingRequests.ts';

describe('createPendingRequestTracker', () => {
  it('returns a token on start and lets complete() resolve it, removing it from tracking', () => {
    const tracker = createPendingRequestTracker();
    const token = tracker.start('/api/generate', 'POST', '/chat', 0, null);

    const result = tracker.complete(token);
    expect(result).toEqual({ alreadyReportedAbandoned: false });

    // Completed once — a second complete() call finds nothing (already removed).
    expect(tracker.complete(token)).toBeUndefined();
  });

  it('complete() returns undefined for an unknown/evicted token', () => {
    const tracker = createPendingRequestTracker();
    expect(tracker.complete(Symbol('never-started'))).toBeUndefined();
  });

  describe('sweepAbandoned', () => {
    it('returns every still-pending entry and none that already completed', () => {
      const tracker = createPendingRequestTracker();
      tracker.start('/api/generate', 'POST', '/chat', 0, 'hash-abc');
      const completedToken = tracker.start('/api/users', 'GET', '/profile', 0, null);
      tracker.complete(completedToken);

      const swept = tracker.sweepAbandoned();
      expect(swept).toEqual([
        { url: '/api/generate', method: 'POST', page: '/chat', startTime: 0, bodyHash: 'hash-abc' },
      ]);
    });

    it('does not report the same still-pending request twice across repeated sweeps', () => {
      const tracker = createPendingRequestTracker();
      tracker.start('/api/generate', 'POST', '/chat', 0, null);

      expect(tracker.sweepAbandoned()).toHaveLength(1); // e.g. tab backgrounded
      expect(tracker.sweepAbandoned()).toHaveLength(0); // e.g. tab backgrounded again later
    });

    it("tells complete() to skip re-recording a request that was already swept as abandoned", () => {
      const tracker = createPendingRequestTracker();
      const token = tracker.start('/api/generate', 'POST', '/chat', 0, null);

      tracker.sweepAbandoned(); // tab closes; request never resolves in the common case

      // In the rare case the underlying promise resolves anyway (e.g. a keepalive fetch), the
      // interceptor's completion path must know not to record it a second time.
      const result = tracker.complete(token);
      expect(result).toEqual({ alreadyReportedAbandoned: true });
    });
  });

  describe('bounded FIFO cap', () => {
    it('evicts the oldest pending entry once the cap is reached', () => {
      const tracker = createPendingRequestTracker({ maxPending: 2 });
      const tokenA = tracker.start('/api/a', 'GET', null, 0, null);
      tracker.start('/api/b', 'GET', null, 0, null);
      tracker.start('/api/c', 'GET', null, 0, null); // evicts a

      expect(tracker.complete(tokenA)).toBeUndefined();
    });
  });
});
