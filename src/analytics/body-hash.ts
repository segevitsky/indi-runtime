/**
 * Non-cryptographic hash for detecting "is this the same request body" — mirrors aggregator.ts's
 * query-param hashing exactly (djb2, equality-only, never a security primitive). Needed for
 * brief 1.6's "same file/job re-submitted" detection: two calls to the same endpoint with an
 * identical body (a re-uploaded file, a resubmitted form) are a real duplicate species, distinct
 * from an accidental double-click or a deliberate different-input iteration — but only the SDK
 * ever sees the actual body, so the signature has to be computed here, not server-side.
 */
import { hashString } from './aggregator.ts';

/** Returns a hash of `body`, or null if there's nothing to hash (GET/HEAD calls pass undefined) or
 * the body's shape can't be cheaply read. Never throws — a hashing failure just means no
 * signature, not a broken request. File/Blob bodies are hashed on cheap metadata (name, size,
 * lastModified, type), not byte content — reading a multi-MB video upload's bytes synchronously in
 * the intercepted call would be slow and disproportionate to what "detect the same file" needs;
 * two distinct files sharing all of that metadata is vanishingly rare. */
export function hashRequestBody(body: unknown): string | null {
  if (body == null) return null;

  try {
    if (typeof body === 'string') {
      return body.length > 0 ? hashString(body) : null;
    }

    if (typeof File !== 'undefined' && body instanceof File) {
      return hashString(`${body.name}|${body.size}|${body.lastModified}|${body.type}`);
    }

    if (typeof Blob !== 'undefined' && body instanceof Blob) {
      return hashString(`${body.size}|${body.type}`);
    }

    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      const parts: string[] = [];
      body.forEach((value, key) => {
        if (typeof File !== 'undefined' && value instanceof File) {
          parts.push(`${key}=${value.name}|${value.size}|${value.lastModified}`);
        } else {
          parts.push(`${key}=${String(value)}`);
        }
      });
      return parts.length > 0 ? hashString(parts.sort().join('&')) : null;
    }

    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
      const entries = Array.from(body.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v}`);
      return entries.length > 0 ? hashString(entries.join('&')) : null;
    }

    // ArrayBuffer/ReadableStream/other exotic body types aren't cheaply readable without consuming
    // them (which would interfere with the actual request) — no signature, not an error.
    return null;
  } catch {
    return null;
  }
}
