import { describe, it, expect, afterEach } from 'vitest';
import { indi } from './index.ts';

/**
 * M5 — the public API surface must remain stable. This asserts every documented method
 * exists and is callable, and that the analytics accessors behave before/after init.
 */
describe('public API surface', () => {
  afterEach(() => indi.destroy());

  it('exposes the full documented method set', () => {
    const methods = [
      'init',
      'destroy',
      'watch',
      'unwatch',
      'relearn',
      'isInitialized',
      'getConfig',
      'defineFlow',
      'getStats',
      'getTrace',
      'flushStats',
      'flushSessions',
      'flushRemoteReports',
      'isRemoteReportingEnabled',
    ] as const;
    for (const m of methods) {
      expect(typeof (indi as Record<string, unknown>)[m]).toBe('function');
    }
  });

  it('analytics accessors are safe before init', () => {
    expect(indi.getStats()).toEqual([]);
    expect(indi.getTrace()).toBeNull();
    // Flushing / defining a flow before init must not throw.
    expect(() => indi.defineFlow('x', ['/a'])).not.toThrow();
    expect(() => indi.flushStats()).not.toThrow();
    expect(() => indi.flushSessions()).not.toThrow();
  });

  it('init returns clean state and accepts the new config options', () => {
    indi.init({
      pathRules: [{ pattern: /^\/t\/[^/]+/, replacement: '/t/:slug' }],
      persistSessions: false,
      disableSessions: false,
      respectDoNotTrack: true,
      redactValues: true,
      analyticsFlushIntervalMs: 5000,
    });
    expect(indi.getStats()).toEqual([]);
    expect(indi.isInitialized()).toBe(true);
  });
});
