import { describe, it, expect, beforeEach } from 'vitest';
import { createSessionManager, isDoNotTrackEnabled } from './session.ts';

describe('createSessionManager', () => {
  beforeEach(() => {
    globalThis.sessionStorage.clear();
    globalThis.localStorage.clear();
  });

  describe('session lifecycle', () => {
    it('returns a stable ID within an active session', () => {
      let clock = 0;
      const sm = createSessionManager({ now: () => clock });
      const first = sm.getSessionId();
      clock = 1000;
      const second = sm.getSessionId();
      expect(first).toBe(second);
      expect(first).toBeTruthy();
    });

    it('starts a new session after the inactivity timeout', () => {
      let clock = 0;
      const sm = createSessionManager({ timeoutMs: 1000, now: () => clock });
      const first = sm.getSessionId();
      clock = 2000; // beyond the 1000ms timeout
      const second = sm.getSessionId();
      expect(second).not.toBe(first);
    });

    it('keeps the session alive when activity stays within the timeout', () => {
      let clock = 0;
      const sm = createSessionManager({ timeoutMs: 1000, now: () => clock });
      const first = sm.touch();
      clock = 900;
      sm.touch(); // refresh
      clock = 1700; // 800ms after last touch -> still alive
      expect(sm.getSessionId()).toBe(first);
    });

    it('resetSession() issues a fresh ID', () => {
      const sm = createSessionManager();
      const first = sm.getSessionId();
      const reset = sm.resetSession();
      expect(reset).not.toBe(first);
      expect(sm.getSessionId()).toBe(reset);
    });
  });

  describe('opacity', () => {
    it('produces random, distinct IDs across managers', () => {
      const a = createSessionManager().getSessionId();
      globalThis.sessionStorage.clear();
      const b = createSessionManager().getSessionId();
      expect(a).not.toBe(b);
      expect(a).toMatch(/[0-9a-f-]{16,}/i);
    });
  });

  describe('disabled (DNT / config)', () => {
    it('issues no ID and stores nothing when disabled', () => {
      const sm = createSessionManager({ disabled: true });
      expect(sm.getSessionId()).toBeNull();
      expect(sm.touch()).toBeNull();
      expect(sm.resetSession()).toBeNull();
      expect(sm.isEnabled()).toBe(false);
      expect(globalThis.sessionStorage.getItem('indi.session')).toBeNull();
    });
  });

  describe('storage selection', () => {
    it('uses sessionStorage by default', () => {
      createSessionManager().getSessionId();
      expect(globalThis.sessionStorage.getItem('indi.session')).toBeTruthy();
      expect(globalThis.localStorage.getItem('indi.session')).toBeNull();
    });

    it('uses localStorage when persist is enabled', () => {
      createSessionManager({ persist: true }).getSessionId();
      expect(globalThis.localStorage.getItem('indi.session')).toBeTruthy();
      expect(globalThis.sessionStorage.getItem('indi.session')).toBeNull();
    });
  });

  describe('storage failure fallback', () => {
    it('still issues a stable ID when storage throws', () => {
      const throwingStorage = {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('blocked');
        },
        removeItem: () => {},
        clear: () => {},
        key: () => null,
        length: 0,
      } as unknown as Storage;

      let clock = 0;
      const sm = createSessionManager({ storage: throwingStorage, now: () => clock });
      const first = sm.getSessionId();
      clock = 500;
      expect(first).toBeTruthy();
      expect(sm.getSessionId()).toBe(first); // in-memory fallback keeps it stable
    });
  });
});

describe('isDoNotTrackEnabled', () => {
  it('detects DNT "1" and "yes"', () => {
    expect(isDoNotTrackEnabled({ doNotTrack: '1' })).toBe(true);
    expect(isDoNotTrackEnabled({ doNotTrack: 'yes' })).toBe(true);
  });

  it('is false when DNT is off or unset', () => {
    expect(isDoNotTrackEnabled({ doNotTrack: '0' })).toBe(false);
    expect(isDoNotTrackEnabled({ doNotTrack: null })).toBe(false);
    expect(isDoNotTrackEnabled({})).toBe(false);
  });
});
