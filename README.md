# @indi/runtime

Lightweight SDK for monitoring your APIs in production. Auto-learns response schemas and detects violations — missing fields, type mismatches, schema drift, slow responses, and unexpected status codes — **and** collects privacy-safe analytics (traffic, latency percentiles, waste signals, and user journeys) that power your Indi dashboard insights.

Zero dependencies. Works with any framework. Runs in the browser.

## Install

```bash
npm install @indi/runtime
```

## Quick Start

Sign up at [indimapper.com](https://www.indimapper.com/login) to get your API key and team ID, then:

```js
import { indi } from '@indi/runtime';

indi.init({
  apiKey: 'your-api-key',
  teamId: 'your-team-id',
});

// Monitor specific endpoints for contract violations
indi.watch('/api/users', { learningPeriod: 20 });
indi.watch('/api/orders', { maxResponseTime: 500 });

// Or monitor all API calls at once
indi.watch('/api/*');

// Optionally name a funnel you care about
indi.defineFlow('checkout', ['/api/search', '/api/cart', '/api/checkout'], {
  goal: '/api/checkout',
});
```

## How It Works

1. **Intercepts** — Patches `fetch` and `XMLHttpRequest` to inspect responses without affecting your app.
2. **Learns** — Observes the first N responses of watched endpoints to build a schema baseline.
3. **Validates** — After learning, every response is checked against the baseline.
4. **Analyzes** — *Every* intercepted call is aggregated into privacy-safe stats (counts, latency histogram, duplicates, field-presence) and ordered session traces.
5. **Reports** — Violations, endpoint stats, and session traces flush to your [Indi dashboard](https://www.indimapper.com/login) on an interval and on page unload.

## What gets collected (and where it goes)

`teamId` enables reporting. Three streams flow to Supabase:

| Stream | Table | Contents |
|--------|-------|----------|
| Violations | `violations` | Contract violations on watched endpoints |
| Endpoint stats | `endpoint_stats` | Per-endpoint call counts, status classes, latency histogram, duplicate counts, field-presence |
| Session traces | `session_traces` | Ordered, per-session API-call sequences (each event carries the templated `page` it fired from) + matched flow tags |

Everything is **templated and values-free** — see [Privacy](#privacy).

## Privacy

Indi is designed so that **no response values, raw URLs, query strings, or user-derived IDs ever leave the browser**:

- **URL templating** — `/api/users/12345?token=secret` → `/api/users/:id`. Query strings and path IDs (including emails/tokens) are stripped before anything is stored or sent.
- **Values-free by construction** — endpoint stats and field-presence record field *names, types, and rates* (e.g. `phoneNumber: 0.95`), never field *values*.
- **Opaque sessions** — session IDs are random (`crypto.randomUUID`), never derived from user/auth data, stored in `sessionStorage` (cleared on tab close) by default.
- **Do-Not-Track** — honored by default; when set, journeys are disabled (endpoint stats still collected).
- **Violation redaction** — outgoing violation reports template the endpoint URL and redact any accidental data values. Disable with `redactValues: false`.

## API

### `indi.init(config)`

| Option | Type | Description |
|--------|------|-------------|
| `apiKey` | `string` | Your API key from the dashboard |
| `teamId` | `string` | Your team ID — **required to enable reporting** |
| `sampleRate` | `number` | `0`-`1`, fraction of requests to *validate* (counting is always 100%) |
| `defaults.maxResponseTime` | `number` | Max response time in ms |
| `defaults.expectedStatus` | `number[]` | Expected status codes |
| `defaults.learningPeriod` | `number` | Responses to observe before locking a schema (default `20`) |
| `pathRules` | `{ pattern: RegExp, replacement: string }[]` | Extra URL templating rules for app-specific IDs |
| `persistSessions` | `boolean` | Use `localStorage` (cross-tab) instead of `sessionStorage` (default `false`) |
| `disableSessions` | `boolean` | Turn off journey tracking entirely (default `false`) |
| `respectDoNotTrack` | `boolean` | Disable journeys when DNT is set (default `true`) |
| `redactValues` | `boolean` | Scrub PII from violation reports (default `true`) |
| `analyticsFlushIntervalMs` | `number` | How often analytics snapshots flush |
| `getCurrentRoute` | `() => string \| null` | Returns the current route pattern for journey `page` capture (wire to your router, e.g. React Router `matchRoutes`). Falls back to templating `window.location.pathname`. Always templated. |
| `statsEndpoint` / `sessionEndpoint` / `remoteEndpoint` | `string` | Override the Supabase REST endpoints |

### `indi.watch(endpoint, options?)`

Start monitoring an endpoint for contract violations. Supports wildcards: `indi.watch('/api/*')`.

| Option | Type | Description |
|--------|------|-------------|
| `method` | `string` | HTTP method to match |
| `maxResponseTime` | `number` | Max response time in ms |
| `expectedStatus` | `number[]` | Expected status codes |
| `learningPeriod` | `number` | Responses before locking schema |

### `indi.defineFlow(name, steps, options?)`

Define a named funnel for precise server-side tracking. `steps` are endpoint paths (templated automatically); `options.goal` marks the conversion step (defaults to the last step).

```js
indi.defineFlow('signup', ['/api/register', '/api/verify'], { goal: '/api/verify' });
```

### `indi.getStats()` / `indi.getTrace()`

Inspect the current in-memory analytics snapshot and session trace (useful for debugging).

### `indi.flushStats()` / `indi.flushSessions()` / `indi.flushRemoteReports()`

Force an immediate flush to the dashboard.

### `indi.relearn(endpoint, method?)`

Reset the learned schema for an endpoint. The next N responses re-learn a fresh baseline. You can also trigger this from the dashboard's "Re-learn" button.

### `indi.unwatch(endpoint)` / `indi.destroy()`

Stop monitoring an endpoint / unpatch everything and clean up (flushes pending reports first).

## Violation Types

| Type | Description |
|------|-------------|
| `missing_field` | A required field is missing from the response |
| `type_mismatch` | A field's type changed (e.g. `number` became `string`) |
| `schema_drift` | A new field appeared that wasn't seen during learning |
| `slow_response` | Response time exceeded the threshold |
| `unexpected_status` | Status code not in the expected list |

## License

MIT
