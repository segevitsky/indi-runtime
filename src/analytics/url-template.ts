/**
 * Path templating / URL normalization.
 *
 * Collapses high-cardinality, identifier-bearing URLs into stable templates so
 * endpoint stats and session traces are groupable AND free of PII. Every URL that
 * enters the analytics pipeline must pass through `templatePath` first — no raw IDs,
 * query strings, or fragments flow past this boundary.
 *
 *   /api/users/12345            -> /api/users/:id
 *   /api/users/12345/orders/9   -> /api/users/:id/orders/:id
 *   /api/sessions/<uuid>        -> /api/sessions/:uuid
 *   /u/user@example.com         -> /u/:id        (privacy: email never leaves the browser)
 */

/** App-specific templating rule, applied to the whole (origin/query-stripped) path. */
export interface PathRule {
  pattern: RegExp;
  replacement: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INT_RE = /^\d+$/;
const LONG_HEX_RE = /^[0-9a-f]{16,}$/i;
// Crockford base32 / ULID (26 chars, no I L O U).
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * Reduce a full or relative URL to just its path: drop origin, query string, and hash.
 * Mirrors the normalization already used for endpoint matching in index.ts.
 */
function toPathname(url: string): string {
  let pathname: string;
  try {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      pathname = new URL(url).pathname;
    } else {
      pathname = url.split('?')[0].split('#')[0];
    }
  } catch {
    pathname = url.split('?')[0].split('#')[0];
  }
  // Strip a trailing slash (but keep the root "/").
  if (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }
  return pathname || '/';
}

/**
 * Decide whether a single path segment is a dynamic identifier that should be
 * templated away. Conservative by default: short, word-like segments (e.g. `users`,
 * `orders`, `v1`) are kept; anything that looks like an ID, hash, token, or contains
 * PII markers is replaced.
 */
function templateSegment(segment: string): string {
  if (segment === '' || segment.startsWith(':')) {
    // Empty (leading slash) or already-templated by a custom rule — leave as-is.
    return segment;
  }

  // PII marker: emails / userinfo embedded in a path segment.
  if (segment.includes('@')) return ':id';

  if (UUID_RE.test(segment)) return ':uuid';
  if (INT_RE.test(segment)) return ':id';
  if (LONG_HEX_RE.test(segment)) return ':id';
  if (ULID_RE.test(segment)) return ':id';

  // Long opaque tokens (base64-ish / JWT segments / API keys): mixed letters + digits.
  if (segment.length >= 24 && /[a-z]/i.test(segment) && /\d/.test(segment)) {
    return ':id';
  }

  return segment;
}

/**
 * Template a URL into a stable, PII-free path.
 *
 * @param url   Absolute or relative URL.
 * @param rules Optional app-specific rules, applied to the whole path before
 *              per-segment templating. Useful for IDs that don't match the built-in
 *              heuristics (e.g. short slugs): `{ pattern: /^\/t\/[^/]+/, replacement: '/t/:slug' }`.
 */
export function templatePath(url: string, rules?: PathRule[]): string {
  let path = toPathname(url);

  if (rules) {
    for (const rule of rules) {
      path = path.replace(rule.pattern, rule.replacement);
    }
  }

  // Split on "/", template each segment, rejoin. Leading slash -> first segment is "".
  const templated = path
    .split('/')
    .map(templateSegment)
    .join('/');

  return templated || '/';
}
