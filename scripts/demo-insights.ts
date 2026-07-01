/**
 * Throwaway demo: drives the M1 analytics engine with realistic traffic and prints
 * the insights it produces. Run with Node 24:  node scripts/demo-insights.ts
 *
 * This is not part of the SDK build — it exists to make the engine's output visible.
 */
import { createAggregator, estimatePercentile } from '../src/analytics/aggregator.ts';
import { createSessionManager } from '../src/analytics/session.ts';
import { createSequenceRecorder } from '../src/analytics/sequence.ts';
import { createFlowRegistry } from '../src/analytics/flows.ts';

// --- Simulate a burst of production API traffic -----------------------------
const agg = createAggregator();

function hit(url: string, method: string, status: number, ms: number, times = 1) {
  for (let i = 0; i < times; i++) agg.record(url, method, status, ms + Math.round((Math.random() - 0.5) * ms * 0.3));
}

// High-traffic reads, mostly fast. Note distinct IDs collapse to /api/products/:id.
hit('/api/products/101', 'GET', 200, 40, 800);
hit('/api/products/102', 'GET', 200, 45, 700);
hit('/api/products/103', 'GET', 500, 120, 30); // some errors
hit('/api/search?q=shoes', 'GET', 200, 180, 400); // slower
hit('/api/search?q=hats', 'GET', 200, 220, 350);
hit('/api/checkout', 'POST', 201, 600, 120); // slow + lower volume
hit('/api/checkout', 'POST', 500, 900, 18); // checkout failures

// Duplicate storm: same call fired repeatedly in a tight window.
for (let i = 0; i < 50; i++) agg.record('/api/cart', 'GET', 200, 30);

console.log('\n=== ENDPOINT INSIGHTS ===');
console.log(
  ['endpoint'.padEnd(24), 'calls'.padStart(7), 'err%'.padStart(6), 'p50'.padStart(6), 'p95'.padStart(6), 'p99'.padStart(6), 'dup'.padStart(5)].join(' ')
);
for (const s of agg.getAll().sort((a, b) => b.callCount - a.callCount)) {
  const errors = s.statusClasses['4xx'] + s.statusClasses['5xx'];
  const errPct = ((errors / s.callCount) * 100).toFixed(1);
  console.log(
    [
      `${s.method} ${s.endpoint}`.padEnd(24),
      String(s.callCount).padStart(7),
      `${errPct}%`.padStart(6),
      `${estimatePercentile(s, 0.5)}ms`.padStart(6),
      `${estimatePercentile(s, 0.95)}ms`.padStart(6),
      `${estimatePercentile(s, 0.99)}ms`.padStart(6),
      String(s.duplicateCount).padStart(5),
    ].join(' ')
  );
}

// --- Simulate one user's journey --------------------------------------------
const session = createSessionManager();
const seq = createSequenceRecorder();
const flows = createFlowRegistry();
flows.define('checkout', ['/api/search', '/api/products/:id', '/api/cart', '/api/checkout'], {
  goal: '/api/checkout',
});

const journey: Array<[string, string, number, number]> = [
  ['/api/search?q=shoes', 'GET', 200, 180],
  ['/api/products/101', 'GET', 200, 40],
  ['/api/products/102', 'GET', 200, 45],
  ['/api/cart', 'GET', 200, 30],
  ['/api/checkout', 'POST', 201, 600],
];
for (const [url, method, status, ms] of journey) {
  const sid = session.touch();
  seq.record(url, method, status, ms, sid);
}

const trace = seq.getTrace()!;
console.log('\n=== USER JOURNEY (session ' + trace.sessionId.slice(0, 8) + '…) ===');
console.log(trace.events.map((e) => `${e.method} ${e.step} (${e.status}, ${e.durMs}ms @ +${e.tOffsetMs}ms)`).join('\n  → '));

console.log('\n=== FLOW TAGS ===');
console.log(flows.matchTrace(trace.events.map((e) => e.step)));
console.log('');
