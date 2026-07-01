import { describe, it, expect } from 'vitest';
import { createSequenceRecorder } from './sequence.ts';

describe('createSequenceRecorder', () => {
  describe('ordered recording', () => {
    it('records calls in order with monotonic offsets and durations', () => {
      let clock = 0;
      const rec = createSequenceRecorder({ now: () => clock });

      clock = 0;
      rec.record('/api/search', 'GET', 200, 12, 's1');
      clock = 100;
      rec.record('/api/product', 'GET', 200, 34, 's1');
      clock = 250;
      rec.record('/api/checkout', 'POST', 201, 56, 's1');

      const trace = rec.getTrace()!;
      expect(trace.sessionId).toBe('s1');
      expect(trace.events.map((e) => e.step)).toEqual(['/api/search', '/api/product', '/api/checkout']);
      expect(trace.events.map((e) => e.tOffsetMs)).toEqual([0, 100, 250]);
      expect(trace.events.map((e) => e.durMs)).toEqual([12, 34, 56]);
      expect(trace.events[2].method).toBe('POST');
      expect(trace.events[2].status).toBe(201);
    });
  });

  describe('event cap', () => {
    it('enforces the per-session cap and counts dropped events', () => {
      const rec = createSequenceRecorder({ maxEvents: 2, now: () => 0 });
      rec.record('/api/a', 'GET', 200, 1, 's1');
      rec.record('/api/b', 'GET', 200, 1, 's1');
      rec.record('/api/c', 'GET', 200, 1, 's1'); // dropped

      const trace = rec.getTrace()!;
      expect(trace.events).toHaveLength(2);
      expect(trace.droppedEvents).toBe(1);
    });
  });

  describe('values-free steps', () => {
    it('templates the endpoint and drops query strings', () => {
      const rec = createSequenceRecorder({ now: () => 0 });
      rec.record('/api/users/12345?token=secret', 'GET', 200, 10, 's1');

      const step = rec.getTrace()!.events[0].step;
      expect(step).toBe('/api/users/:id');
      expect(step).not.toContain('secret');
      expect(step).not.toContain('12345');
    });
  });

  describe('session boundaries', () => {
    it('starts a fresh trace when the session ID changes', () => {
      let clock = 0;
      const rec = createSequenceRecorder({ now: () => clock });
      rec.record('/api/a', 'GET', 200, 1, 's1');
      clock = 50;
      rec.record('/api/b', 'GET', 200, 1, 's2'); // new session

      const trace = rec.getTrace()!;
      expect(trace.sessionId).toBe('s2');
      expect(trace.events.map((e) => e.step)).toEqual(['/api/b']);
      expect(trace.startedAt).toBe(50);
    });

    it('records nothing when journeys are disabled (null session)', () => {
      const rec = createSequenceRecorder({ now: () => 0 });
      rec.record('/api/a', 'GET', 200, 1, null);
      expect(rec.getTrace()).toBeNull();
    });
  });

  describe('takeTrace', () => {
    it('returns the trace and clears events while the session continues', () => {
      let clock = 0;
      const rec = createSequenceRecorder({ now: () => clock });
      rec.record('/api/a', 'GET', 200, 1, 's1');
      rec.record('/api/b', 'GET', 200, 1, 's1');

      const taken = rec.takeTrace()!;
      expect(taken.events).toHaveLength(2);

      // Session continues; new events accumulate against the same trace.
      clock = 300;
      rec.record('/api/c', 'GET', 200, 1, 's1');
      const next = rec.getTrace()!;
      expect(next.sessionId).toBe('s1');
      expect(next.events.map((e) => e.step)).toEqual(['/api/c']);
    });
  });
});
