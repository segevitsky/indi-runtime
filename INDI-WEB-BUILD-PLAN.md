# Indi — `indi-web` Build Plan (Dashboard + Claude Agent)

> Handoff from the SDK side. This is the plan for the **`indi-web` repo** — a **Vite + React SPA**
> (static build, **no Next.js, no Vercel serverless functions**), Supabase, Claude API.
> The SDK (`indi-runtime`) is done and already writing to Supabase.
> Copy this file into the `indi-web` repo and execute from there.

## Where code runs (Vite SPA — read this first)

A Vite SPA has **no server runtime**, so the split is:

| Concern                                                  | Runs where                                           | Why                                                        |
| -------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------- |
| Reads (`endpoint_stats`, `session_traces`, `violations`) | **Browser**, via `supabase-js` with the user session | RLS scopes to the team; data is already values-free        |
| Insights computation (KPIs, percentiles, waste)          | **Browser**                                          | Pure transforms over the fetched aggregates                |
| Flow mining (funnels, drop-offs)                         | **Browser** (v1)                                     | Same — move to an Edge Function later if it gets heavy     |
| **Claude recommendation call**                           | **Supabase Edge Function (Deno)**                    | The `ANTHROPIC_API_KEY` must never enter the client bundle |

So the **only** server-side piece is one Supabase Edge Function. There are no `/api` routes and no
Next.js. If you later want server-side compute (large teams), add more Edge Functions — don't reach
for Vercel serverless.

## The contract you're building against (already live)

The SDK writes three tables in the **existing** Supabase project `odgbuevicaklqygbykos`
(migration `006_create_analytics_tables.sql`). You consume them; you don't change the SDK.

| Table            | Grain                                 | Key columns                                                                                                                                                                                                                                                             |
| ---------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `violations`     | one row per contract violation        | `endpoint` (templated), `method`, `type`, `path`, `message`, `expected`, `actual`, `response_time`, `status_code`, `created_at`                                                                                                                                         |
| `endpoint_stats` | one row per endpoint per flush window | `endpoint` (templated, e.g. `/api/users/:id`), `method`, `window_start`/`window_end` (**BIGINT epoch-ms**), `call_count`, `status_2xx..5xx`, `status_other`, `latency_buckets` (jsonb int[]), `latency_sum`, `latency_max`, `duplicate_count`, `field_presence` (jsonb) |
| `session_traces` | one row per session-trace flush       | `session_id`, `started_at`/`ended_at` (**BIGINT epoch-ms**), `events` (jsonb: `[{step, method, status, tOffsetMs, durMs}]`), `flow_tags` (jsonb: `[{name, matched, converted}]`), `status_summary` (jsonb)                                                              |

**Five things that will bite you if you forget them:**

1. **Timestamps are BIGINT epoch-ms**, not `timestamptz`. Convert: `to_timestamp(window_start / 1000.0)`.
2. **Reads are RLS-gated to the team's authenticated user** (`team_id IN (SELECT id FROM teams WHERE user_id = auth.uid())`). Read with the **user's Supabase session**, never the anon key. The anon key can only INSERT.
3. **Latency is a fixed histogram**, bucket upper bounds `[10,25,50,100,250,500,1000,2500,5000, ∞]` ms. Compute percentiles server-side from `latency_buckets` — mirror `estimatePercentile` in the SDK's `src/analytics/aggregator.ts`.
4. **`endpoint` is already templated** (`/api/users/:id`) — group directly, no cleanup needed.
5. **`session_traces` rows are per-flush**; one session can span several rows. **Merge by `session_id`** (ordering events by `tOffsetMs`) before mining journeys.

## Decisions carried over from the SDK plan

- **Money = measured waste × customer-supplied infra cost.** No invented "47% / $0.01 per 1K." Waste signals you actually have: `duplicate_count`, error rates (status classes), slow-endpoint volume (percentiles × call_count).
- **Journeys are core.** Flow mining is server-side (cross-session view lives here). Named funnels arrive pre-tagged in `flow_tags`; auto-mine the rest.
- **Claude is a single structured call**, not an agent — it reads computed insights JSON and returns schema-validated recommendations. Start simple.

---

# Milestones

## M1 — Data access + insights computation _(server-side, no UI yet)_

### Step 1.1 — Supabase browser client (RLS, user-scoped)

- **Files:** `src/lib/supabase.ts`.
- `createClient(url, anonKey)` from `@supabase/supabase-js`, authenticated with the logged-in
  user's session so RLS returns only that team's rows. The **anon key here is fine** — RLS is what
  scopes the data; auth comes from the user's JWT, not the key. Never ship a service-role key to the
  browser.
- **Tests:** a seeded user sees only their team's rows; a different user sees none.

### Step 1.2 — Insights computation module

- **Files:** `lib/insights/compute.ts`.
- Read `endpoint_stats` + `violations` for a team over a time range; produce:
  - **KPIs:** total calls/day, error rate, health score, waste ratio.
  - **Per-endpoint:** call_count, error%, p50/p95/p99 (from `latency_buckets`), duplicate_count.
  - **Waste signals:** duplicate calls, error-and-retry volume, slow-endpoint volume.
  - **Money:** `savings = wasteRatio × customerInfraCost` (customer-supplied; see Step 3.4).
- Port `estimatePercentile(buckets, latencyMax, p)` from the SDK verbatim (same bucket bounds).
- **Tests** — `lib/insights/compute.test.ts`: percentile parity with the SDK on a known histogram;
  waste ratio math; empty-data returns zeros, not NaN.

### Step 1.3 — Fixtures

- **Files:** `lib/insights/__fixtures__/`.
- Realistic `endpoint_stats` / `session_traces` / `violations` rows (the SDK's
  `scripts/demo-insights.ts` output is a good reference) so UI + Claude prompt work offline.

## M2 — Flow mining + API routes

### Step 2.1 — Flow mining engine _(the algorithmic core — schedule real time)_

- **Files:** `lib/journeys/mine.ts`.
- Input: `session_traces` for a team. Steps:
  1. **Merge** rows by `session_id`; concatenate `events`, sort by `tOffsetMs`.
  2. **Mine frequent sequences** — prefix-tree / PrefixSpan-lite over the ordered `step` lists;
     surface flows like `search → product → checkout (70% of sessions)`.
  3. **Funnels:** per-step retention for each mined + named (`flow_tags`) flow.
  4. **Drop-off points:** where sessions exit the funnel prefix.
  5. **Conversion:** `flow_tags[].converted` for named flows; goal-step reached for mined ones.
  6. **Per-flow cost / violations / performance:** join flow steps back to `endpoint_stats`
     (cost = Σ call cost across steps) and `violations` (per endpoint in the flow).
- **Tests** — `lib/journeys/mine.test.ts`: merge-by-session ordering; a planted 70%-frequency
  sequence is surfaced; drop-off point identified; named `flow_tags` merged with mined flows.

### Step 2.2 — Data hooks (client-side; no API routes)

- There are no server API routes in a Vite SPA. Expose the computed data through React hooks that
  read Supabase directly and run the M1/M2.1 transforms in the browser:
  - `useInsights(range)` → endpoint metrics + KPIs (via `lib/insights/compute`).
  - `useJourneys(range)` → flows, funnels, drop-offs, cost/violations/perf per flow (via `lib/journeys/mine`).
  - `useViolations(range)` → contract violations (direct read).
- **Files:** `src/hooks/useInsights.ts`, `useJourneys.ts`, `useViolations.ts`.
- **Tests:** hooks return the computed shape against seeded/mocked Supabase data; unauthenticated →
  empty (RLS returns no rows, not an error).

## M3 — Dashboard UI _(the approved dark design)_

### Step 3.1 — Layout + top KPIs

- Money metrics (biggest/brightest): monthly savings, calls/day, speed improvement, health score.

### Step 3.2 — Content sections

- Contract Violations · Where Money Is Leaking · #1 Priority Fix · Slow Endpoints · Recommendations.

### Step 3.3 — Journeys section

- Funnel / sankey / drop-off viz; **cost per flow, violations per flow, performance per flow**.

### Step 3.4 — Customer infra-cost input

- A settings field where the customer enters their monthly infra cost; persisted per team.
  All dollar figures derive from it × measured waste. **Never hardcode a savings number.**
- **Tests:** components render from fixtures; money figures are `input × wasteRatio`, not constants.

## M4 — Claude Agent (recommendations) _(build last; easiest to bolt on)_

### Step 4.1 — Recommendation Edge Function (Supabase / Deno)

- **File:** `supabase/functions/recommendations/index.ts`.
- **Surface: a single structured Claude call** (not an agent). Read-insights → return-JSON; simplest tier.
- **Model:** `claude-opus-4-8` (swap to `claude-sonnet-4-6` for a cheaper/faster tier — an explicit
  cost decision). **Adaptive thinking** on. **Structured output** via `messages.parse()` +
  `zodOutputFormat` so the result is schema-valid — no brittle parsing.
- **Auth is automatic:** Supabase Edge Functions verify the caller's JWT by default (`verify_jwt`),
  so only logged-in users can invoke it. The SPA calls it with `supabase.functions.invoke(...)`,
  which attaches the user's JWT.
- **The client sends the already-computed insights JSON** (it computed them for the dashboard
  anyway); the function just calls Claude. (If you'd rather not trust client-sent numbers, have the
  function re-read Supabase with the caller's JWT and recompute — optional for v1.)

```ts
// supabase/functions/recommendations/index.ts  (Deno)
import Anthropic from "npm:@anthropic-ai/sdk";
import { z } from "npm:zod";
import { zodOutputFormat } from "npm:@anthropic-ai/sdk/helpers/zod";

const client = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY") });

const RecSchema = z.object({
	priorityFix: z.object({ title: z.string(), rationale: z.string() }),
	recommendations: z.array(
		z.object({
			title: z.string(),
			endpoint: z.string(),
			problem: z.string(),
			fix: z.string(),
			severity: z.enum(["high", "medium", "low"]),
			estimatedMonthlySavingsUsd: z.number(),
		}),
	),
});

const SYSTEM = `You are Indi's API optimization analyst. You receive measured, privacy-safe
analytics for a company's production APIs (traffic, latency percentiles, error rates, duplicate
calls, contract violations, and user journeys). Recommend concrete, high-impact fixes.
Rules: only reason from the numbers provided; never invent traffic or costs. Dollar estimates must
derive from the supplied wasteRatio and infraCost — if those are absent, set savings to 0. Rank by
measured impact.`;

const cors = {
	"Access-Control-Allow-Origin": "*", // tighten to your dashboard origin in prod
	"Access-Control-Allow-Headers": "authorization, content-type",
};

Deno.serve(async (req) => {
	if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
	try {
		const { insights } = await req.json();
		const response = await client.messages.parse({
			model: "claude-opus-4-8",
			max_tokens: 16000,
			thinking: { type: "adaptive" },
			system: [
				{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } },
			],
			messages: [{ role: "user", content: JSON.stringify(insights) }],
			output_config: { format: zodOutputFormat(RecSchema) },
		});
		return new Response(JSON.stringify(response.parsed_output), {
			headers: { ...cors, "Content-Type": "application/json" },
		});
	} catch (err) {
		// Fail soft — the dashboard still renders computed metrics without Claude.
		return new Response(JSON.stringify({ error: String(err) }), {
			status: 502,
			headers: cors,
		});
	}
});
```

Deploy + secret (once):

```sh
supabase secrets set ANTHROPIC_API_KEY=sk-ant-...        # server-side only, never in the SPA
supabase functions deploy recommendations
```

Call from the SPA:

```ts
const { data } = await supabase.functions.invoke("recommendations", {
	body: { insights },
});
```

- **Key custody:** `ANTHROPIC_API_KEY` lives in Supabase secrets — it is never in the Vite bundle,
  never a `VITE_*` var, never reaches the browser.
- **Deno note:** the SDK works in Deno via `npm:` specifiers. If the `helpers/zod` subpath ever
  misbehaves under Deno, fall back to raw `fetch` to `https://api.anthropic.com/v1/messages` with
  `output_config.format` in the body — same result.
- **Cost control:** recommendations aren't per-page-load — generate on demand and cache per team for
  N minutes. Opus 4.8 is $5/$25 per M tok; insights JSON is small, so cost is output-dominated.
- **Tests:** feed a fixture insights blob → assert the response matches `RecSchema`; savings are 0
  when `infraCost`/`wasteRatio` are absent; a Claude error returns 502 and the SPA degrades gracefully.

### Step 4.2 — Render recommendations + #1 priority fix

- Wire `priorityFix` and `recommendations` into the M3 sections.

## M5 — Integration, security, launch

- **End-to-end:** point a staging app at the live SDK → confirm rows land → dashboard shows real
  numbers → Claude produces recommendations.
- **Security pass:** confirm dashboard reads use the **user session** (RLS), the **anon key is never
  used for reads**, and `ANTHROPIC_API_KEY` is server-only. Rate-limit the recommendations route.
- **Perf:** the insights/journeys computation over large windows — paginate or pre-aggregate if slow.
- **Launch checklist** below.

---

# Architecture at a glance

```
Vite React SPA (browser, user Supabase session)
   │  authenticated reads (RLS-scoped) ──► Supabase (endpoint_stats, session_traces, violations)
   │  lib/insights (compute) + lib/journeys (mine)   ← run in the browser
   │
   │  supabase.functions.invoke("recommendations", { insights })   (JWT attached)
   ▼
Supabase Edge Function (Deno)  ──►  Claude API (claude-opus-4-8, structured output)
        ANTHROPIC_API_KEY (Supabase secret — never in the SPA bundle)
```

No Next.js, no Vercel serverless. The SPA is a static build (host anywhere — Vercel static,
Netlify, Supabase hosting); the only server code is the one Edge Function.

# Timeline (aligns with the 6–8 week SDK plan)

| Week | indi-web                                               |
| ---- | ------------------------------------------------------ |
| 1    | M1 data access + insights compute + fixtures           |
| 2    | M2 flow mining + API routes                            |
| 3    | M3 dashboard UI (KPIs, sections)                       |
| 4    | M3 journeys viz + infra-cost input; M4 Claude route    |
| 5–6  | M4 render recs; M5 integration, security, perf, launch |

# Risks

- **Flow mining is the hard part** — validate on fixtures before wiring the UI.
- **Percentile parity** — a wrong port of the histogram math makes the whole "3.2x faster" claim wrong; unit-test against the SDK's values.
- **RLS misconfig** — the easiest security mistake is reading with the service-role/anon key and leaking cross-team data. Read with the user session.
- **Claude cost/latency** — cache recommendations; don't regenerate on every render.

# Definition of done

- [ ] Dashboard shows real per-endpoint metrics, contract violations, and waste signals from the live tables.
- [ ] Journeys section shows mined flows, funnels, drop-offs, and cost/violations/performance per flow.
- [ ] Claude returns schema-valid, flow-aware recommendations; the dashboard still works if Claude is down.
- [ ] Every dollar figure = customer infra cost × measured waste ratio (no constants).
- [ ] All reads are RLS-scoped to the logged-in team; `ANTHROPIC_API_KEY` is server-only; recs route is rate-limited.
- [ ] Staging end-to-end run passed against the live SDK.

```

```
