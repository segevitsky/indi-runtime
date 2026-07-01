# Indi — Phase B Build Plan (SDK side: `indi-runtime`)

> Companion to the Indi project brief. Covers the **SDK work in this repo** in depth, with the
> `indi-web` work (API endpoints, flow mining, Claude Agent, dashboard) as **Track B** — pull that
> repo into the session when we reach M4.
>
> **Goal: ONE production-ready product, not an MVP.** User journeys are **core**, not deferred.
> Timeline: **6–8 weeks**.

## Decisions baked into this plan

1. **Architecture:** The SDK is browser code; it **cannot** write `insights.md` to disk/GitHub.
   Data path: **SDK → Supabase (endpoint stats + session traces) → indi-web computes insights &
   mines flows server-side**. `insights.md` is a *dashboard export*, not an SDK output.
2. **Journeys:** The SDK emits **per-session API-call traces** (ordered, templated, values-free).
   **Flow identification / funnels / drop-offs are mined server-side** where a cross-session view
   exists. The SDK does *not* identify flows locally (no cross-session data; CPU-heavy).
3. **Flow definition = hybrid:** server auto-mines frequent sequences **plus** an optional
   `indi.defineFlow(name, steps)` API for named funnels/conversions the customer wants tracked
   precisely. *(Open product decision — change to pure-auto or pure-config if preferred.)*
4. **Money model:** Only report **measured** waste (duplicate calls, error/retry rates, slow
   endpoints, cost-per-flow from real call counts). Customer supplies infra cost; savings =
   measured waste ratio × their cost. No invented "47% / $0.01 per 1K" figures.
5. **Privacy is a first-class constraint:** path templating + query-strip on every URL, opaque
   random session IDs, `sessionStorage` default, values-free payloads, DNT/consent honored.
6. **Two pre-existing defects fixed regardless:** unbounded in-memory arrays (memory leak) and
   raw `expected`/`actual` values shipped to Supabase (PII leak).

## What already exists (reuse)
- `fetch`/`XHR` interception → `InterceptedResponse{ url, method, status, responseTime, body, contentType }`.
- Confidence learner: `field.appearances / totalObservations` **is** the field-presence rate.
- Contract violations fully built and batched to Supabase `violations`.
- Batched remote reporter pattern in `src/reporters/remote.ts` — template for the new reporters.

## What's net-new
- **Path templating** (`/api/users/123` → `/api/users/:id`) — foundation for stats + journeys + privacy.
- Per-endpoint **counters** + **latency histogram** + **duplicate detection**.
- **Session manager** (opaque ID, sliding expiry) and **sequence recorder** (per-session traces).
- **Optional flow definitions** (`indi.defineFlow`).
- **Two reporters**: endpoint stats + session traces, flushed to Supabase.
- **Hardening**: bounded memory, PII redaction, session privacy.

---

# Track A — SDK (`indi-runtime`)

## M1 — Aggregation Engine (with journey support)

### Step 1.1 — Path templating / URL normalization  *(foundation — build first)*
- **Goal:** Collapse high-cardinality URLs and strip secrets so stats and traces are groupable and safe.
- **Files:** `src/analytics/url-template.ts`.
- **Design:** `templatePath(url) -> string`:
  - drop origin + query/hash (extend existing normalization in `index.ts`).
  - replace path segments matching: integers, UUIDs, long hex/base64, and ULID-like tokens
    with `:id` (or `:uuid`). Keep known static segments.
  - configurable extra rules via `config.pathRules` (regex → replacement) for app-specific IDs.
- **Tests** — `src/analytics/url-template.test.ts`:
  - `/api/users/12345` → `/api/users/:id`; `/api/users/12345/orders/9` → `/api/users/:id/orders/:id`.
  - UUID and 32-char hex segments templated; static words (`/api/users`) untouched.
  - query string and `#hash` removed; trailing slash normalized.
  - custom `pathRules` applied (e.g. `/t/abc123` → `/t/:slug`).
  - email/token embedded in a path segment is templated away (privacy assertion).
- **Done when:** every downstream module uses `templatePath`; no raw IDs flow past this point.

### Step 1.2 — Endpoint aggregator (bounded, values-free)
- **Goal:** Per-endpoint counters + latency distribution in bounded memory.
- **Files:** `src/analytics/aggregator.ts`, `src/analytics/types.ts`.
- **Design:** `EndpointStats { callCount, statusClasses{2xx,3xx,4xx,5xx,other},
  latency: FixedHistogram([10,25,50,100,250,500,1000,2500,5000,∞]ms), latencySum, latencyMax,
  duplicateCount, windowStart, lastSeen }`. Key = `method + ' ' + templatePath(url)`.
  Cap `MAX_ENDPOINTS` (500); LRU-evict + `droppedEndpoints` counter. Accepts only
  `(key, status, responseTime)` — **never** `response.body`.
  `estimatePercentile(hist, p)` for server/debug parity.
- **Tests** — `src/analytics/aggregator.test.ts`:
  - status classing (200/301/404/500/418→other); histogram bucketing (30→≤50, 600→≤1000, 9000→∞).
  - p50/p95/p99 land in expected buckets; `latencyMax`/`latencySum` correct.
  - endpoint cap evicts LRU and bumps `droppedEndpoints`.
  - **values-free:** body with `email`/`name` → no value strings stored anywhere.

### Step 1.3 — Duplicate / redundant-call detection (waste signal)
- **Goal:** Count wasteful repeats without storing payloads.
- **Files:** extend `aggregator.ts`.
- **Design:** rolling FIFO map (cap 256) of `hash(method + templatedPath)` → last timestamp;
  recurrence within `DUPLICATE_WINDOW_MS` (default 1000ms) → `duplicateCount++`. Request line only.
- **Tests:** two identical GETs in-window → `1`; spaced out → `0`; FIFO cap holds (no growth).

### Step 1.4 — Field-presence projection
- **Goal:** Surface presence rates per endpoint (names + types only).
- **Files:** helper in `aggregator.ts` / `confidence-learner.ts` → `{ field: presenceRate }`.
- **Tests:** locked schema with 60%-present `nickname` → ~0.6; no values present.

### Step 1.5 — Session manager  *(journey core)*
- **Goal:** Assign an opaque session ID that survives same-tab navigation and expires on inactivity.
- **Files:** `src/analytics/session.ts`.
- **Design:**
  - ID via `crypto.randomUUID()` (fallback random) — **never** derived from user/auth data.
  - Stored in `sessionStorage` by default (cleared on tab close). `localStorage` only via explicit
    `config.persistSessions: true` (longer journeys, but document the consent implication).
  - Sliding expiry: new session after `SESSION_TIMEOUT_MS` inactivity (default 30 min, GA-style).
  - `getSessionId()`, `touch()`, `resetSession()`. Honor `navigator.doNotTrack` and
    `config.disableSessions` → journeys off, endpoint stats still work.
- **Tests** — `src/analytics/session.test.ts` (jsdom):
  - stable ID within a session; new ID after simulated timeout.
  - ID is opaque/random and not equal to any input identifier.
  - DNT / `disableSessions` → `getSessionId()` returns null and no trace recording.
  - `sessionStorage` default; `localStorage` only when `persistSessions`.

### Step 1.6 — Sequence recorder  *(journey core)*
- **Goal:** Record the ordered, bounded, values-free API-call trace for the current session.
- **Files:** `src/analytics/sequence.ts`.
- **Design:** per session, append `{ step: templatedEndpoint, method, status, tOffsetMs, durMs }`
  on each watched response. Cap `MAX_EVENTS_PER_SESSION` (default 200; drop-with-counter on overflow).
  No bodies, no raw URLs, no query — templated path only. Expose `getTrace()` and
  `takeTrace()` (returns + clears, for flush).
- **Tests** — `src/analytics/sequence.test.ts`:
  - three calls recorded in order with monotonic offsets and durations.
  - event cap enforced; overflow counter increments; memory bounded.
  - steps are templated (no raw IDs/query); status captured.
  - new session starts a fresh trace.

### Step 1.7 — Optional flow definitions  *(hybrid model)*
- **Goal:** Let customers name funnels/conversions for precise server-side tracking.
- **Files:** extend `src/index.ts` public API + `src/analytics/flows.ts`.
- **Design:** `indi.defineFlow(name, steps[], { goal? })` stores a declarative flow (templated step
  patterns + optional goal step marking conversion). The SDK just **tags traces** with any defined
  flow names matched as a subsequence; actual funnel/drop-off math is server-side.
- **Tests** — `src/analytics/flows.test.ts`:
  - a trace containing the defined steps in order → tagged with the flow name.
  - out-of-order / missing-step trace → not tagged.
  - goal step reached vs not → conversion flag set correctly on the tag.

## M2 — Stats Reporter + Supabase (endpoint stats **and** journeys)

### Step 2.1 — Endpoint-stats reporter
- **Files:** `src/reporters/stats-reporter.ts` (mirror `remote.ts`).
- **Design:** flush snapshots per endpoint/window to Supabase `endpoint_stats`
  `(team_id, endpoint, method, window_start, window_end, call_count, status_2xx..5xx, status_other,
  latency_buckets jsonb, latency_sum, latency_max, duplicate_count, field_presence jsonb)`.
  Interval (default 30s) + unload (`visibilitychange`/`pagehide`) via `navigator.sendBeacon`,
  falling back to the **original** fetch (recursion guard like `remote.ts`). Reset counters after flush.
- **Tests** — `src/reporters/stats-reporter.test.ts`:
  - exact column shape; **no response values** in payload.
  - interval flush (fake timers); counters reset post-flush; unload uses `sendBeacon`;
    network failure swallowed (never throws into host app).

### Step 2.2 — Session-trace reporter  *(journey core)*
- **Files:** `src/reporters/session-reporter.ts`.
- **Design:** flush session traces to Supabase `session_traces`
  `(team_id, session_id, started_at, ended_at, events jsonb, flow_tags jsonb, status_summary jsonb)`.
  **Flush on unload is mandatory** (sessions end when the tab closes) → `sendBeacon` primary.
  Also flush when a trace hits the event cap. `events` are templated, values-free.
- **Tests** — `src/reporters/session-reporter.test.ts`:
  - trace payload shape; events templated & values-free; `session_id` opaque.
  - unload flush via `sendBeacon`; cap-triggered mid-session flush; failure swallowed.

### Step 2.3 — Wire everything into the SDK
- **Files:** modify `src/index.ts`.
- **Design:**
  - In `handleInterceptedResponse`: `session.touch()`, `recordResponse(...)` (counts include
    sampled-out requests — counting is cheap; only schema validation respects `sampleRate`),
    `sequence.record(...)`, flow-tag check.
  - In `indi.init` (when `teamId`): init session + both reporters alongside `initRemoteReporter`.
  - In `indi.destroy`: flush + destroy both reporters, clear aggregator/session/sequence.
  - New public API: `defineFlow`, `getStats`, `getTrace`, `flushStats`, `flushSessions`.
- **Tests** — `src/analytics/integration.test.ts`:
  - N responses → `getStats().callCount === N` and `getTrace()` has N ordered events.
  - counts include sampled-out; schema validation still respects `sampleRate`.
  - `destroy()` flushes both reporters then zeroes state.

## M3 — Hardening + Privacy

### Step 3.1 — Bound in-memory arrays
- **Goal:** Fix unbounded `interceptedResponses`/`reportedViolations` (`src/index.ts:32-33`).
- **Design:** capped ring buffers (last 100) **or** gate behind `config.debug`; production keeps ~nothing.
- **Tests:** push 1000 → retained ≤ cap; debug mode unchanged.

### Step 3.2 — PII redaction in violations
- **Goal:** Stop shipping raw `expected`/`actual` values (`index.ts:142-143`, `remote.ts:88-89`).
- **Design:** default `redactValues: true` → ship type/shape descriptor, not the literal; opt-in escape hatch.
- **Tests:** violation on `"user@example.com"` → payload has type, never the email; opt-in restores raw.

### Step 3.3 — Journey / session privacy audit
- **Goal:** Prove no PII leaves the browser via traces.
- **Design:** assert templating on every event path; query/hash stripped; session IDs opaque/random;
  DNT + `disableSessions` honored end-to-end; `sessionStorage` default. Document data retention
  expectations for `indi-web`.
- **Tests** — `src/analytics/privacy.test.ts`:
  - end-to-end: feed URLs/bodies with emails, ids, tokens → outgoing endpoint_stats **and**
    session_traces payloads contain none of them.
  - DNT set → zero session/trace network calls; endpoint stats still flow.

## M4 — Dashboard + Claude Agent  *(Track B; needs Track A M1–M2 live)*
See **Track B** below. Track A contributes: stable payload contracts + a fixture generator
(`src/analytics/__fixtures__/`) producing realistic `endpoint_stats` + `session_traces` for
indi-web development and Claude-prompt testing.

## M5 — Testing + Launch (SDK)
- **Step 5.1:** Coverage pass — every analytics module ≥ target; add edge cases (clock skew,
  storage disabled/quota, `crypto` absent, beacon unavailable, huge sessions).
- **Step 5.2:** Real-world test — point the demo (`src/main.ts`) at multi-endpoint sequences and a
  defined flow; verify traces + stats land in Supabase staging.
- **Step 5.3:** Docs — README: new config (`pathRules`, `persistSessions`, `disableSessions`,
  `redactValues`, `debug`, `flushIntervalMs`), `defineFlow`, accessors, privacy posture,
  "no `insights.md` from SDK."
- **Step 5.4:** `npm run test` green, `npm run build` clean, version `0.0.3 → 0.2.0`.
- **Tests:** public-API smoke test asserting the full surface exists and is typed.

---

# Track B — `indi-web` (separate repo)

> Add the repo before M4. The SDK's job ends at Supabase; flow intelligence is server-side.

1. **Migrations:** `endpoint_stats`, `session_traces` (+ indexes on `team_id, *_start`).
2. **Flow mining engine:** frequent-sequence mining over `session_traces` (prefix-tree / PrefixSpan-lite)
   → flows like `search → product → checkout (70%)`; **funnels** (per-step retention), **conversions**
   (goal step reached), **drop-off points** (where sessions exit). Merge auto-mined flows with
   `defineFlow` named flows.
3. **API endpoints:** `GET /api/insights` (endpoint metrics + percentiles from `latency_buckets`),
   `GET /api/journeys` (flows, funnels, drop-offs, cost-per-flow, violations-per-flow,
   perf-per-flow), `GET /api/violations`.
4. **Money:** cost-per-flow = Σ(call cost across flow steps) using customer-supplied infra cost ×
   measured waste ratio.
5. **Dashboard:** approved dark UI — journeys (sankey/funnel/drop-off), cost per flow, violations per
   flow, performance per flow, plus endpoint KPIs and contract violations.
6. **Claude Agent:** reads computed JSON, returns **schema-validated structured** flow-specific
   recommendations (e.g. "checkout flow drops 40% at `/api/shipping` — P99 2.1s; cache or split").
7. **`insights.md` export (optional):** generated server-side from computed insights.

---

# Timeline (6–8 weeks)

| Week | Track A (this repo) | Track B (indi-web) |
|---|---|---|
| **1** | M1.1 templating, M1.2 aggregator, M1.3 duplicates, M1.4 presence | migrations: `endpoint_stats`, `session_traces` |
| **2** | M1.5 session, M1.6 sequence, M1.7 defineFlow | scaffold API routes; ingest test data |
| **3** | M2.1 + M2.2 reporters, M2.3 wiring; fixtures | `GET /api/insights`; endpoint KPIs render |
| **4** | M3 hardening + privacy audit | **flow mining engine** + `GET /api/journeys` |
| **5** | M5 coverage + edge cases | dashboard: journeys/funnels/drop-offs, cost/violations/perf per flow |
| **6** | M5 real-world test (staging) + docs | Claude Agent → structured flow recommendations |
| **7–8** | buffer: perf, edge cases, beacon/storage quirks, release `0.2.0` | polish, money-input UX, optional `insights.md`, launch |

# Hard parts / risk register
- **Server-side flow mining** is the algorithmic core — schedule real time; validate on fixtures early.
- **Cardinality:** templating quality decides whether mining is tractable — invest in M1.1 + `pathRules`.
- **Unload reliability:** sessions are lost if the final flush misses — `sendBeacon` + cap-flush mitigate.
- **Privacy/consent:** traces are sensitive; DNT, opaque IDs, `sessionStorage`, retention policy are non-negotiable.
- **MPA vs SPA:** SPAs give long single-context sessions; MPAs re-init per page — session must live in storage (it does).

# Open product decision
- **Flow definition model** — plan assumes **hybrid** (auto-mine + optional `defineFlow`).
  Switch to pure-auto (drop M1.7) or pure-config (drop server mining) if you prefer.

# Definition of done (production)
- [ ] SDK emits bounded, templated, values-free `endpoint_stats` **and** `session_traces` to Supabase.
- [ ] No response values, raw URLs, query strings, or user-derived IDs leave the browser.
- [ ] In-memory state bounded; no leak in a long-lived tab; DNT/consent honored.
- [ ] indi-web mines flows/funnels/drop-offs and shows cost, violations, and performance **per flow**.
- [ ] Claude Agent returns structured, flow-specific recommendations.
- [ ] Money figures derive only from measured waste × customer-supplied cost.
- [ ] Full test suite green; build clean; SDK `0.2.0`; staging real-world test passed.
