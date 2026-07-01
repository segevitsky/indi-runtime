/**
 * Session manager.
 *
 * Assigns an opaque, random session ID that survives same-tab navigation and expires
 * after a period of inactivity (GA-style sliding window). The ID is NEVER derived from
 * user/auth data. Stored in `sessionStorage` by default (cleared when the tab closes);
 * `localStorage` only when `persist` is explicitly enabled.
 *
 * Journeys can be switched off entirely via `disabled` (e.g. Do-Not-Track or config),
 * in which case no ID is issued and nothing is stored — endpoint stats still work.
 */

const STORAGE_KEY = 'indi.session';
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes of inactivity

interface StoredSession {
  id: string;
  last: number;
}

export interface SessionOptions {
  /** Explicit storage backend (tests / custom). Defaults to session- or localStorage. */
  storage?: Storage;
  /** Persist across tab close using localStorage instead of sessionStorage. */
  persist?: boolean;
  /** Inactivity timeout before a new session starts. */
  timeoutMs?: number;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
  /** When true, no session is issued and nothing is stored. */
  disabled?: boolean;
  /** Injectable ID generator for deterministic tests. */
  randomId?: () => string;
}

export interface SessionManager {
  /** Current session ID (creating/rotating as needed), or null when disabled. */
  getSessionId(): string | null;
  /** Mark activity and return the current session ID, or null when disabled. */
  touch(): string | null;
  /** Force a brand-new session and return its ID, or null when disabled. */
  resetSession(): string | null;
  isEnabled(): boolean;
}

/** True if the browser signals Do-Not-Track. */
export function isDoNotTrackEnabled(nav?: { doNotTrack?: string | null }): boolean {
  const source = nav ?? (typeof navigator !== 'undefined' ? navigator : undefined);
  const dnt = source?.doNotTrack ?? (globalThis as { doNotTrack?: string | null }).doNotTrack;
  return dnt === '1' || dnt === 'yes';
}

function defaultRandomId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  // Fallback for environments without crypto.randomUUID.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = Math.floor(Math.random() * 16);
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function pickStorage(options: SessionOptions): Storage | undefined {
  if (options.storage) return options.storage;
  try {
    return options.persist ? globalThis.localStorage : globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

export function createSessionManager(options: SessionOptions = {}): SessionManager {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());
  const randomId = options.randomId ?? defaultRandomId;
  const disabled = options.disabled ?? false;
  const storage = pickStorage(options);

  // Fallback when storage is unavailable or throws (private mode, quota, etc.).
  let memory: StoredSession | null = null;

  function read(): StoredSession | null {
    if (storage) {
      try {
        const raw = storage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as StoredSession;
        if (typeof parsed?.id === 'string' && typeof parsed?.last === 'number') return parsed;
        return null;
      } catch {
        return memory;
      }
    }
    return memory;
  }

  function write(session: StoredSession): void {
    memory = session;
    if (storage) {
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify(session));
      } catch {
        // Keep the in-memory copy; storage is best-effort.
      }
    }
  }

  /** Ensure a current, non-expired session exists and refresh its activity timestamp. */
  function ensure(): string | null {
    if (disabled) return null;
    const t = now();
    const existing = read();
    const id = existing && t - existing.last <= timeoutMs ? existing.id : randomId();
    write({ id, last: t });
    return id;
  }

  return {
    getSessionId: ensure,
    touch: ensure,
    resetSession: () => {
      if (disabled) return null;
      const id = randomId();
      write({ id, last: now() });
      return id;
    },
    isEnabled: () => !disabled,
  };
}
