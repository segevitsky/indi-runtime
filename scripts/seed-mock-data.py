#!/usr/bin/env python3
"""Seed realistic mock analytics into the Indi Supabase tables for dashboard display.

Inserts into endpoint_stats, session_traces, violations for the real team via the anon
key (RLS allows anon insert). Idempotency: this appends rows — run once. To reset, delete
rows in the Supabase Table Editor (anon has no DELETE policy).
"""
import json
import time
import urllib.request

BASE = "https://odgbuevicaklqygbykos.supabase.co/rest/v1"
KEY = "sb_publishable_iBPK_t8lnmU4bFbwMxUQZw_6dhM6N21"
TEAM = "017d549d-0278-4227-a91d-a74fbf6bb15d"

NOW = int(time.time() * 1000)
DAY = 24 * 3600 * 1000
WINDOW_START = NOW - DAY
WINDOW_END = NOW

# Representative latency (ms) per histogram bucket; bounds [10,25,50,100,250,500,1000,2500,5000, inf]
BUCKET_REP = [7, 18, 38, 75, 175, 375, 750, 1750, 3750]


def make_buckets(call_count, weights, max_ms):
    total = float(sum(weights))
    buckets = [round(w / total * call_count) for w in weights]
    buckets[weights.index(max(weights))] += call_count - sum(buckets)  # fix rounding
    latency_sum = sum(buckets[i] * BUCKET_REP[i] for i in range(9)) + buckets[9] * max_ms
    top = max(i for i, b in enumerate(buckets) if b > 0)
    latency_max = max_ms if buckets[9] > 0 else BUCKET_REP[min(top, 8)]
    return buckets, latency_sum, latency_max


def post(table, rows):
    body = json.dumps(rows).encode()
    req = urllib.request.Request(
        f"{BASE}/{table}",
        data=body,
        method="POST",
        headers={
            "apikey": KEY,
            "Authorization": f"Bearer {KEY}",
            "Content-Type": "application/json",
            "Prefer": "return=minimal",
        },
    )
    try:
        with urllib.request.urlopen(req) as resp:
            print(f"  {table}: HTTP {resp.status}  ({len(rows)} rows)")
    except urllib.error.HTTPError as e:
        print(f"  {table}: HTTP {e.code}  {e.read().decode()[:300]}")


# --- endpoint_stats --------------------------------------------------------
# (endpoint, method, call_count, weights[10], max_ms, 2xx,3xx,4xx,5xx,other, dup, presence)
ENDPOINTS = [
    ("/api/products/:id", "GET", 1_500_000,
     [12, 30, 34, 16, 5, 2, 0.6, 0.3, 0.1, 0], 900,
     1_470_000, 0, 6_000, 24_000, 0, 210_000,
     {"id": {"presence": 1.0, "types": ["number"]},
      "name": {"presence": 1.0, "types": ["string"]},
      "price": {"presence": 1.0, "types": ["number"]},
      "inStock": {"presence": 0.92, "types": ["boolean"], "requirement": "optional"}}),
    ("/api/search", "GET", 748_000,
     [1, 4, 10, 20, 34, 22, 7, 1.5, 0.5, 0], 1400,
     748_000, 0, 0, 0, 0, 41_000, None),
    ("/api/users/:id", "GET", 305_000,
     [20, 34, 28, 12, 4, 1.5, 0.4, 0.1, 0, 0], 700,
     303_400, 0, 1_600, 0, 0, 12_400,
     {"id": {"presence": 1.0, "types": ["number"]},
      "email": {"presence": 1.0, "types": ["string"]},
      "phoneNumber": {"presence": 0.95, "types": ["string"], "requirement": "optional"},
      "nickname": {"presence": 0.61, "types": ["string"], "requirement": "optional"}}),
    ("/api/recommendations", "GET", 201_000,
     [0, 1, 3, 8, 24, 30, 22, 9, 3, 0], 4200,
     198_900, 0, 0, 2_100, 0, 33_000, None),
    ("/api/checkout", "POST", 121_000,
     [0, 0, 1, 4, 12, 28, 32, 16, 6, 1], 6800,
     105_270, 0, 0, 15_730, 0, 900,
     {"orderId": {"presence": 1.0, "types": ["string"]},
      "total": {"presence": 1.0, "types": ["number"]},
      "status": {"presence": 1.0, "types": ["string"]}}),
    ("/api/cart", "GET", 96_000,
     [30, 34, 22, 9, 3, 1.2, 0.5, 0.2, 0, 0], 600,
     96_000, 0, 0, 0, 0, 61_000, None),
    ("/api/login", "POST", 82_000,
     [2, 8, 20, 30, 24, 12, 3, 0.7, 0.3, 0], 1500,
     69_700, 0, 12_300, 0, 0, 0, None),
]

stats_rows = []
for ep, method, cc, weights, max_ms, s2, s3, s4, s5, so, dup, presence in ENDPOINTS:
    buckets, lsum, lmax = make_buckets(cc, weights, max_ms)
    stats_rows.append({
        "team_id": TEAM, "endpoint": ep, "method": method,
        "window_start": WINDOW_START, "window_end": WINDOW_END,
        "call_count": cc,
        "status_2xx": s2, "status_3xx": s3, "status_4xx": s4, "status_5xx": s5, "status_other": so,
        "latency_buckets": buckets, "latency_sum": lsum, "latency_max": lmax,
        "duplicate_count": dup, "field_presence": presence,
    })

# --- session_traces (journeys) ---------------------------------------------
# Build a checkout funnel with realistic drop-off + a browse-only flow + a login flow.
def ev(step, method, status, off, dur):
    return {"step": step, "method": method, "status": status, "tOffsetMs": off, "durMs": dur}


def status_summary(events):
    out = {}
    for e in events:
        s = e["status"]
        c = "2xx" if 200 <= s < 300 else "3xx" if s < 400 else "4xx" if s < 500 else "5xx" if s < 600 else "other"
        out[c] = out.get(c, 0) + 1
    return out


CHECKOUT_STEPS = ["/api/search", "/api/products/:id", "/api/cart", "/api/checkout"]


def checkout_session(i, reach, converted):
    """reach = how many of the 4 funnel steps the session completed (2..4)."""
    events, off = [], 0
    seq = [
        ("/api/search", "GET", 200, 180),
        ("/api/products/:id", "GET", 200, 42),
        ("/api/cart", "GET", 200, 35),
        ("/api/checkout", "POST", 201 if converted else 500, 620 if converted else 900),
    ]
    for step, m, st, dur in seq[:reach]:
        events.append(ev(step, m, st, off, dur))
        off += dur + 400
    return {
        "team_id": TEAM, "session_id": f"mock-checkout-{i:03d}",
        "started_at": NOW - (i * 900_000) - 3_600_000, "ended_at": NOW - (i * 900_000) - 3_600_000 + off,
        "events": events,
        "flow_tags": [{"name": "checkout", "matched": reach == 4, "converted": converted}],
        "status_summary": status_summary(events),
    }


sessions = []
# 40 sessions enter; classic funnel drop-off: 40 search, 34 product, 22 cart, 14 checkout (11 convert)
plan = [(4, True)] * 11 + [(4, False)] * 3 + [(3, False)] * 8 + [(2, False)] * 12 + [(1, False)] * 6
for i, (reach, conv) in enumerate(plan):
    sessions.append(checkout_session(i, reach, conv))

# A browse-only flow and a login flow for variety
for i in range(6):
    off = 0
    evs = []
    for step, m, st, dur in [("/api/search", "GET", 200, 190),
                             ("/api/products/:id", "GET", 200, 40),
                             ("/api/recommendations", "GET", 200, 820),
                             ("/api/products/:id", "GET", 200, 44)]:
        evs.append(ev(step, m, st, off, dur)); off += dur + 500
    sessions.append({
        "team_id": TEAM, "session_id": f"mock-browse-{i:03d}",
        "started_at": NOW - i * 700_000 - 1_800_000, "ended_at": NOW - i * 700_000 - 1_800_000 + off,
        "events": evs, "flow_tags": [], "status_summary": status_summary(evs),
    })

# --- violations ------------------------------------------------------------
VIOLATIONS = [
    ("/api/checkout", "POST", "unexpected_status", "", "Status 500 not in expected statuses [200, 201]", [200, 201], 500, 912, 500),
    ("/api/checkout", "POST", "slow_response", "", "Response time 2840ms exceeded maximum 1000ms", 1000, 2840, 2840, 201),
    ("/api/products/:id", "GET", "type_mismatch", "price", "Type mismatch at 'price': expected number, got string", ["number"], "string", 48, 200),
    ("/api/products/:id", "GET", "schema_drift", "flashSale", "New field 'flashSale' was not seen during learning phase", None, "boolean", 51, 200),
    ("/api/users/:id", "GET", "missing_field", "email", "Required field 'email' is missing (appeared in 100% of learned responses)", ["string"], None, 61, 200),
    ("/api/recommendations", "GET", "slow_response", "", "Response time 3980ms exceeded maximum 1500ms", 1500, 3980, 3980, 200),
    ("/api/login", "POST", "unexpected_status", "", "Status 401 not in expected statuses [200]", [200], 401, 210, 401),
    ("/api/cart", "GET", "type_mismatch", "items", "Type mismatch at 'items': expected array, got object", ["array"], "object", 33, 200),
    ("/api/search", "GET", "schema_drift", "sponsored", "New field 'sponsored' was not seen during learning phase", None, "array", 240, 200),
    ("/api/checkout", "POST", "missing_field", "orderId", "Required field 'orderId' is missing (appeared in 99% of learned responses)", ["string"], None, 640, 200),
]
viol_rows = []
for i, (ep, m, t, path, msg, exp, act, rt, sc) in enumerate(VIOLATIONS):
    viol_rows.append({
        "team_id": TEAM, "endpoint": ep, "method": m, "type": t, "path": path or None,
        "message": msg, "expected": exp, "actual": act, "response_time": rt, "status_code": sc,
    })

print("Seeding mock data...")
post("endpoint_stats", stats_rows)
post("session_traces", sessions)
post("violations", viol_rows)
print("Done.")
