# Indi — Context for Claude Code

## Background

Indi is a Chrome DevTools extension built by Segev, a solo developer. It features Blobi — a friendly purple blob character that lives in the browser and helps developers monitor, debug, and test their web applications.

### What Indi Does Today (Extension)

- **Network Monitoring** — intercepts all API calls via `chrome.debugger` API, shows method, status, timing, full request/response details
- **BlobiMan** — a built-in API tester (like Postman but inside DevTools). Pick any captured call or enter a custom URL, edit headers/body, send, see results
- **Blobi's Console** — console errors matched to the API calls that caused them
- **Quick Wins** — proactive suggestions whe n Indi spots slow calls with actionable fix recommendations
- **Indi Flows** — record entire user journeys (login → browse → checkout) and see every API call along the way. 5 flows free per domain
- **Blobi Indicators** — visual markers on page elements showing which API each element calls and its status
- **Auto Schema Learning** — Indi automatically learns API response schemas from the first response and can detect drift
- **Export/Import** — indicators can be exported as JSON and shared between team members

### Tech Stack (Extension)

- TypeScript
- React (UI components)
- Chrome Extension Manifest V3
- Chrome DevTools Protocol for network interception
- Local Storage for data persistence

---

## What We're Building: @indi/runtime

An npm package that brings Indi's monitoring capabilities to production. The extension watches APIs during development — the SDK watches them in production.

### How It Works

1. Developer installs `@indi/runtime`
2. Calls `indi.init()` with API key and default thresholds
3. Annotates elements with `data-indi` attributes OR uses `indi.watch()` for direct API monitoring
4. SDK auto-learns schemas from first response (same logic as the extension)
5. Every subsequent response is validated against the baseline
6. Violations reported to console (free) or to backend (paid)

### Usage Examples

```js
import { indi } from "@indi/runtime";

indi.init({
	apiKey: "team-abc-123",
	defaults: {
		maxResponseTime: 1000,
		expectedStatus: [200, 201],
	},
});
```

```jsx
// Attribute-based monitoring
<button
	data-indi="checkout-button"
	data-indi-max-time={500}
	data-indi-status="200,201"
>
	Pay Now
</button>
```

```js
// Programmatic monitoring
indi.watch("/api/orders", {
	method: "POST",
	maxResponseTime: 500,
	expectedStatus: [200, 201],
});
```

### Core Functionality to Build

**1. Fetch/XHR Interceptor**
Monkey patch `window.fetch` and `XMLHttpRequest` to clone and inspect responses without affecting the app:

```js
const originalFetch = window.fetch;
window.fetch = async (...args) => {
	const response = await originalFetch(...args);
	const clone = response.clone();
	indiRuntime.check(args[0], await clone.json());
	return response;
};
```

**2. Auto Schema Learning**

- First response for a watched endpoint → capture schema (field names, types, nesting)
- Store as baseline
- Every subsequent response → validate against baseline

**3. Validation Engine**
Detect and report:

- `schema_drift` — field added, removed, or type changed
- `slow_response` — exceeded maxResponseTime
- `unexpected_status` — status code not in expectedStatus
- `missing_field` — expected field not in response
- `type_mismatch` — field exists but type changed

**4. data-indi Attribute Support**
Observe DOM elements with `data-indi` attributes. When an element is clicked and triggers an API call, the SDK should associate the call with that element and validate it.

Supported attributes:

- `data-indi="name"` — identifier for this indicator
- `data-indi-max-time={ms}` — response time threshold
- `data-indi-status="200,201"` — expected status codes

**5. Reporting**
Violation report format:

```json
{
	"teamId": "team-abc-123",
	"endpoint": "/api/users",
	"method": "GET",
	"type": "schema_drift",
	"timestamp": "2026-02-12T14:32:00Z",
	"expected": { "id": "number", "name": "string", "email": "string" },
	"actual": {
		"id": "number",
		"name": "string",
		"email": "string",
		"middleName": "string"
	},
	"message": "New field 'middleName' not in expected schema",
	"responseTime": 234,
	"statusCode": 200
}
```

Two modes:

- **Local mode (free)** — log violations to browser console
- **Remote mode (paid)** — POST violations to backend endpoint

**6. Sampling**
`sampleRate` option (0-1) to only validate a percentage of requests. Important for high-traffic production apps.

### Edge Cases to Handle

- Multiple libraries patching fetch (Sentry, LogRocket) — chain correctly
- Service Workers — won't be caught by fetch patch
- GraphQL — single POST endpoint, need to parse query body to identify operation
- Large payloads — skip or sample, `response.clone().json()` has a cost
- Non-JSON responses — skip validation gracefully
- Network errors / timeouts — report as violations

### Package Requirements

- TypeScript
- Tiny bundle size (few KB)
- Zero dependencies
- Tree-shakeable
- Works in any framework (React, Vue, Angular, vanilla JS)
- Async, non-blocking — must not slow down the host app

---

## Backend (Phase 2 — Not Building Yet)

For reference — the SDK will eventually send violations to:

- **Supabase** — hosted PostgreSQL + REST API + auth
- Tables: teams, indicators, violations
- Dashboard: React app at app.indi.dev

But Phase 1 is the runtime only. Console logging is sufficient for now.

---

## Build Order for Phase 1

1. Project setup — TypeScript, build config, npm package structure
2. Fetch interceptor — monkey patch with clone
3. XHR interceptor — same pattern for XMLHttpRequest
4. Schema learner — extract schema from JSON response
5. Validation engine — compare response against learned schema
6. `indi.init()` and `indi.watch()` API
7. `data-indi` attribute observer
8. Console reporter
9. Remote reporter (POST to endpoint)
10. Sampling support
11. Tests
12. Package and publish to npm
