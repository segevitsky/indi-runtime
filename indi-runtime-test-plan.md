# @indi/runtime — Test Plan

Write tests for each step as it's built. Every feature should have tests passing before moving to the next step. Use Vitest as the test runner (works natively with Vite).

---

## Step 1: Fetch Interceptor

**Test: fetch is patched correctly**
- After calling `indi.init()`, `window.fetch` should not be the original fetch
- The original fetch should still be called (the app shouldn't break)

**Test: fetch response is unchanged**
- Make a fetch call → the response the app receives should be identical to what the server returned
- Status, headers, body — all untouched

**Test: fetch response is cloned and inspected**
- Make a fetch call → verify that the interceptor received a copy of the response
- The clone should contain the same body as the original

**Test: non-JSON responses are skipped**
- Fetch an image or HTML → interceptor should not crash
- No validation attempted, no errors thrown

**Test: fetch errors are passed through**
- If the server returns a network error → the app should receive the error normally
- The interceptor should not swallow or modify errors

**Test: multiple fetch calls are all intercepted**
- Make 5 fetch calls → all 5 should be captured by the interceptor

---

## Step 2: XHR Interceptor

**Test: XMLHttpRequest is patched correctly**
- After `indi.init()`, XHR should be intercepted
- Original XHR behavior should be preserved

**Test: XHR response is cloned and inspected**
- Make an XHR call → verify the interceptor captured the response

**Test: XHR works with different methods**
- GET, POST, PUT, DELETE → all intercepted correctly

**Test: XHR errors are passed through**
- Network error on XHR → app receives the error, interceptor doesn't crash

---

## Step 3: Schema Learner

**Test: learns schema from simple flat object**
- Response: `{ "id": 1, "name": "John", "email": "john@test.com" }`
- Learned schema: `{ id: "number", name: "string", email: "string" }`

**Test: learns schema from nested object**
- Response: `{ "user": { "id": 1, "profile": { "age": 30 } } }`
- Learned schema should capture the full nested structure

**Test: learns schema from arrays**
- Response: `{ "users": [{ "id": 1, "name": "John" }] }`
- Schema should capture array item structure

**Test: handles null values**
- Response: `{ "id": 1, "middleName": null }`
- Schema should record `middleName` as `"null"` or `"nullable"`

**Test: handles empty arrays**
- Response: `{ "items": [] }`
- Schema should record `items` as `"array"` (unknown item type)

**Test: handles mixed types in arrays**
- Response: `{ "data": [1, "two", true] }`
- Schema should capture mixed types

---

## Step 4: Validation Engine

**Test: passes when response matches schema**
- Learned schema: `{ id: "number", name: "string" }`
- Response: `{ "id": 2, "name": "Jane" }`
- Result: no violation

**Test: detects new field (schema_drift)**
- Learned: `{ id: "number", name: "string" }`
- Response: `{ "id": 2, "name": "Jane", "middleName": "Lee" }`
- Result: violation with type `schema_drift`, message mentions `middleName`

**Test: detects missing field (missing_field)**
- Learned: `{ id: "number", name: "string", email: "string" }`
- Response: `{ "id": 2, "name": "Jane" }`
- Result: violation with type `missing_field`, message mentions `email`

**Test: detects type mismatch (type_mismatch)**
- Learned: `{ id: "number", name: "string" }`
- Response: `{ "id": "not-a-number", "name": "Jane" }`
- Result: violation with type `type_mismatch`, message mentions `id`

**Test: detects unexpected status code (unexpected_status)**
- Expected: `[200, 201]`
- Response status: `500`
- Result: violation with type `unexpected_status`

**Test: detects slow response (slow_response)**
- Max response time: `500ms`
- Actual response time: `800ms`
- Result: violation with type `slow_response`

**Test: nested object validation works**
- Learned: `{ user: { id: "number", profile: { age: "number" } } }`
- Response: `{ "user": { "id": 1, "profile": { "age": "thirty" } } }`
- Result: violation for `user.profile.age` type mismatch

**Test: multiple violations in one response**
- Missing field + type mismatch in same response → both reported

---

## Step 5: indi.init() and indi.watch()

**Test: init sets global defaults**
- `indi.init({ defaults: { maxResponseTime: 1000 } })`
- Watch an endpoint without specifying maxResponseTime → uses 1000

**Test: watch overrides defaults**
- Default maxResponseTime: 1000
- `indi.watch('/api/fast', { maxResponseTime: 200 })`
- /api/fast should use 200, not 1000

**Test: watch matches endpoints correctly**
- Watch `/api/users` → fetch to `/api/users` triggers validation
- Fetch to `/api/orders` → no validation (not watched)

**Test: watch with method filter**
- Watch `/api/users` with method `GET`
- POST to `/api/users` → not validated
- GET to `/api/users` → validated

**Test: multiple watches work independently**
- Watch `/api/users` with maxTime 500
- Watch `/api/orders` with maxTime 1000
- Each validates with its own thresholds

**Test: init without apiKey works in local mode**
- No apiKey → violations logged to console only, no remote reporting

---

## Step 6: data-indi Attribute Observer

**Test: discovers elements with data-indi**
- DOM has `<button data-indi="checkout">Pay</button>`
- SDK finds and registers it

**Test: click triggers API association**
- Click element with `data-indi` → next fetch call is associated with that element

**Test: data-indi-max-time is respected**
- `<button data-indi="checkout" data-indi-max-time="300">`
- API call takes 500ms → violation reported with the element name "checkout"

**Test: data-indi-status is respected**
- `<button data-indi="checkout" data-indi-status="200,201">`
- API returns 400 → violation reported

**Test: dynamically added elements are discovered**
- Element added to DOM after init → SDK should still pick it up (MutationObserver)

---

## Step 7: Console Reporter

**Test: violations are logged to console**
- Trigger a schema_drift → console.warn should be called with violation details

**Test: console format is readable**
- Log should include: violation type, endpoint, what was expected, what was received

**Test: no console output when no violations**
- Clean response → nothing logged

---

## Step 8: Remote Reporter

**Test: violations are POSTed to endpoint**
- Configure remote endpoint → trigger violation → verify POST was made

**Test: report includes all required fields**
- POST body contains: teamId, endpoint, method, type, timestamp, expected, actual, message, responseTime, statusCode

**Test: failed POST doesn't crash the app**
- Remote endpoint returns 500 → SDK handles gracefully, app continues

**Test: batching works**
- Multiple violations in quick succession → sent as batch, not individual POSTs

---

## Step 9: Sampling

**Test: sampleRate 1.0 checks all requests**
- 100 fetch calls → all 100 validated

**Test: sampleRate 0.1 checks ~10% of requests**
- 100 fetch calls → approximately 10 validated (allow variance)

**Test: sampleRate 0 checks nothing**
- 100 fetch calls → none validated

**Test: sampleRate applies per-request, not per-endpoint**
- Each individual request has an independent chance of being sampled

---

## Integration Tests

**Test: full flow — init, watch, fetch, violation**
- Init SDK → watch an endpoint → make a fetch that violates schema → verify violation is reported to console

**Test: full flow — data-indi attribute**
- Init SDK → add element with data-indi → click it → fetch fires → violation detected

**Test: SDK doesn't break the app**
- Init SDK → make 100 fetch calls → all responses received correctly by the app → no errors thrown

**Test: SDK works alongside other interceptors**
- Install a mock Sentry-like fetch wrapper → init Indi SDK → both receive the response → neither breaks

---

## Demo Page

Build a simple HTML page that imports the SDK and demonstrates all features:
- Several buttons with `data-indi` attributes
- Each button triggers a different fetch call
- Some calls return clean responses, some trigger violations
- Console shows violations in real time
- Use https://jsonplaceholder.typicode.com or https://httpbin.org for test APIs

This page serves as both a manual test and a visual demo for marketing.
