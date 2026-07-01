import { indi } from './index.ts';

// Store original fetch for Supabase calls
const originalFetch = window.fetch.bind(window);

// Track call counts for mock API
const callCounts: Record<string, number> = {};

// Mock API that returns different data on certain calls
function mockFetch(endpoint: string, init?: RequestInit) {
  // Pass through real Supabase calls to original fetch
  if (endpoint.includes('supabase.co')) {
    return originalFetch(endpoint, init);
  }

  callCounts[endpoint] = (callCounts[endpoint] || 0) + 1;
  const count = callCounts[endpoint];

  // Simulate network delay
  return new Promise<Response>((resolve) => {
    setTimeout(() => {
      let data: Record<string, unknown>;

      if (endpoint === '/api/users') {
        // Normal response for first 5 calls (learning phase)
        // Then trigger violations
        if (count <= 5) {
          data = {
            id: count,
            name: `User ${count}`,
            email: `user${count}@example.com`,
            age: 25 + count,
            // "nickname" only appears 60% of the time (3 of 5) - will be optional
            ...(count <= 3 ? { nickname: `nick${count}` } : {}),
          };
        } else if (count === 6) {
          // Missing required field "email"
          data = {
            id: count,
            name: `User ${count}`,
            age: 30,
          };
        } else if (count === 7) {
          // Type mismatch: "age" is string instead of number
          data = {
            id: count,
            name: `User ${count}`,
            email: `user${count}@example.com`,
            age: 'thirty', // Should be number!
          };
        } else if (count === 8) {
          // Schema drift: new field "newFeature"
          data = {
            id: count,
            name: `User ${count}`,
            email: `user${count}@example.com`,
            age: 35,
            newFeature: true, // Never seen before!
          };
        } else {
          // Normal response
          data = {
            id: count,
            name: `User ${count}`,
            email: `user${count}@example.com`,
            age: 25 + count,
          };
        }
      } else if (endpoint === '/api/orders') {
        if (count <= 5) {
          data = {
            orderId: count,
            total: count * 100,
            status: 'pending',
            items: [{ productId: 1, qty: count }],
          };
        } else if (count === 6) {
          // Type mismatch: "total" is string
          data = {
            orderId: count,
            total: '$500', // Should be number!
            status: 'pending',
            items: [{ productId: 1, qty: 2 }],
          };
        } else {
          data = {
            orderId: count,
            total: count * 100,
            status: 'complete',
            items: [{ productId: 1, qty: count }],
          };
        }
      } else {
        data = { error: 'Not found' };
      }

      resolve(
        new Response(JSON.stringify(data), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    }, 50 + Math.random() * 100);
  });
}

// Override window.fetch with our mock BEFORE indi.init()
// This way, indi will intercept our mock fetch calls
window.fetch = mockFetch as typeof window.fetch;

// Initialize Indi SDK — just like a real user would after signing up on the dashboard
indi.init({
  apiKey: 'indi_2cFQNQDO-Ervz-zGRW-xCts-2eoEfibnVrmD',
  teamId: '017d549d-0278-4227-a91d-a74fbf6bb15d',
  defaults: {
    maxResponseTime: 500,
    expectedStatus: [200, 201],
  },
});

// Watch with short learning period for demo
indi.watch('/api/users', { learningPeriod: 5, requiredThreshold: 0.8 });
indi.watch('/api/orders', { learningPeriod: 5, requiredThreshold: 0.8 });

console.log('%c[Indi Demo] SDK initialized', 'color: #8b5cf6; font-weight: bold');
console.log('%c[Indi Demo] Remote reporting: %cENABLED (Supabase)', 'color: #6b7280', 'color: #22c55e; font-weight: bold');
console.log('%c[Indi Demo] Learning period: 5 responses, 80% threshold', 'color: #6b7280');
console.log('%c[Indi Demo] Violations will trigger on calls 6, 7, 8', 'color: #f59e0b');

// Demo UI
const app = document.getElementById('app')!;
app.innerHTML = `
  <div style="font-family: system-ui, sans-serif; max-width: 800px; margin: 40px auto; padding: 20px;">
    <h1 style="color: #8b5cf6; margin-bottom: 8px;">Indi Runtime Demo</h1>
    <p style="color: #6b7280; margin-top: 0;">
      Confidence-based schema learning with mock API
    </p>

    <div style="background: #fef3c7; border: 1px solid #f59e0b; padding: 16px; border-radius: 8px; margin: 16px 0;">
      <h3 style="margin: 0 0 8px 0; color: #92400e;">How this demo works</h3>
      <ul style="margin: 0; padding-left: 20px; color: #78350f;">
        <li><strong>Calls 1-5:</strong> Learning phase - schema is observed, no violations</li>
        <li><strong>Call 6:</strong> Missing required field "email" → <code>missing_field</code></li>
        <li><strong>Call 7:</strong> "age" is string instead of number → <code>type_mismatch</code></li>
        <li><strong>Call 8:</strong> New field "newFeature" → <code>schema_drift</code></li>
      </ul>
    </div>

    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-top: 24px;">
      <div style="background: #f3f4f6; padding: 16px; border-radius: 8px;">
        <h3 style="margin: 0 0 12px 0; color: #374151;">/api/users</h3>
        <div id="users-status" style="font-family: monospace; font-size: 14px; margin-bottom: 12px; color: #6b7280;">
          Calls: 0 | Status: Not started
        </div>
        <div style="display: flex; gap: 8px; flex-wrap: wrap;">
          <button id="fetch-user" style="padding: 10px 20px; background: #8b5cf6; color: white; border: none; border-radius: 6px; cursor: pointer;">
            Fetch User
          </button>
          <button id="auto-users" style="padding: 10px 20px; background: #0ea5e9; color: white; border: none; border-radius: 6px; cursor: pointer;">
            Auto (8 calls)
          </button>
        </div>
      </div>

      <div style="background: #f3f4f6; padding: 16px; border-radius: 8px;">
        <h3 style="margin: 0 0 12px 0; color: #374151;">/api/orders</h3>
        <div id="orders-status" style="font-family: monospace; font-size: 14px; margin-bottom: 12px; color: #6b7280;">
          Calls: 0 | Status: Not started
        </div>
        <div style="display: flex; gap: 8px; flex-wrap: wrap;">
          <button id="fetch-order" style="padding: 10px 20px; background: #8b5cf6; color: white; border: none; border-radius: 6px; cursor: pointer;">
            Fetch Order
          </button>
          <button id="auto-orders" style="padding: 10px 20px; background: #0ea5e9; color: white; border: none; border-radius: 6px; cursor: pointer;">
            Auto (7 calls)
          </button>
        </div>
      </div>
    </div>

    <div style="margin-top: 24px;">
      <button id="reset" style="padding: 10px 20px; background: #6b7280; color: white; border: none; border-radius: 6px; cursor: pointer;">
        Reset Everything
      </button>
    </div>

    <div style="margin-top: 24px;">
      <h3 style="color: #374151; margin-bottom: 8px;">Last Response</h3>
      <pre id="result" style="background: #1f2937; color: #10b981; padding: 16px; border-radius: 8px; overflow: auto; max-height: 300px; font-size: 13px;"></pre>
    </div>

    <div style="margin-top: 24px;">
      <h3 style="color: #374151; margin-bottom: 8px;">Schema Info</h3>
      <pre id="schema-info" style="background: #f3f4f6; padding: 16px; border-radius: 8px; overflow: auto; font-size: 13px; color: #374151;"></pre>
    </div>
  </div>
`;

const resultPre = document.getElementById('result')!;
const schemaInfoPre = document.getElementById('schema-info')!;
const usersStatus = document.getElementById('users-status')!;
const ordersStatus = document.getElementById('orders-status')!;

function updateUI() {
  const usersCount = callCounts['/api/users'] || 0;
  const ordersCount = callCounts['/api/orders'] || 0;

  const usersLearning = indi.isLearningComplete('/api/users', 'GET');
  const ordersLearning = indi.isLearningComplete('/api/orders', 'GET');

  usersStatus.innerHTML = `Calls: <strong>${usersCount}</strong> | Status: ${
    usersCount === 0 ? '⏳ Not started' :
    !usersLearning ? `🔄 Learning (${usersCount}/5)` :
    '✅ Locked'
  }`;

  ordersStatus.innerHTML = `Calls: <strong>${ordersCount}</strong> | Status: ${
    ordersCount === 0 ? '⏳ Not started' :
    !ordersLearning ? `🔄 Learning (${ordersCount}/5)` :
    '✅ Locked'
  }`;

  // Show schema info
  const usersInfo = indi.getSchemaInfo('/api/users', 'GET');
  const ordersInfo = indi.getSchemaInfo('/api/orders', 'GET');

  let schemaText = '';
  if (usersInfo) {
    schemaText += `/api/users:\n  Required: ${usersInfo.required.join(', ')}\n  Optional: ${usersInfo.optional.join(', ') || '(none)'}\n\n`;
  } else {
    schemaText += `/api/users: Still learning...\n\n`;
  }
  if (ordersInfo) {
    schemaText += `/api/orders:\n  Required: ${ordersInfo.required.join(', ')}\n  Optional: ${ordersInfo.optional.join(', ') || '(none)'}`;
  } else {
    schemaText += `/api/orders: Still learning...`;
  }
  schemaInfoPre.textContent = schemaText;
}

async function fetchEndpoint(endpoint: string) {
  // Use window.fetch (which is now: indi interceptor → mockFetch)
  const response = await fetch(endpoint);
  const data = await response.json();
  resultPre.textContent = JSON.stringify(data, null, 2);
  updateUI();
  return data;
}

// Fetch user
document.getElementById('fetch-user')!.addEventListener('click', () => {
  fetchEndpoint('/api/users');
});

// Fetch order
document.getElementById('fetch-order')!.addEventListener('click', () => {
  fetchEndpoint('/api/orders');
});

// Auto users - 8 calls
document.getElementById('auto-users')!.addEventListener('click', async () => {
  console.log('%c[Demo] Starting auto-fetch for /api/users (8 calls)...', 'color: #0ea5e9');
  for (let i = 0; i < 8; i++) {
    await fetchEndpoint('/api/users');
    await new Promise((r) => setTimeout(r, 300));
  }
  console.log('%c[Demo] Auto-fetch complete!', 'color: #22c55e');
});

// Auto orders - 7 calls
document.getElementById('auto-orders')!.addEventListener('click', async () => {
  console.log('%c[Demo] Starting auto-fetch for /api/orders (7 calls)...', 'color: #0ea5e9');
  for (let i = 0; i < 7; i++) {
    await fetchEndpoint('/api/orders');
    await new Promise((r) => setTimeout(r, 300));
  }
  console.log('%c[Demo] Auto-fetch complete!', 'color: #22c55e');
});

// Reset
document.getElementById('reset')!.addEventListener('click', () => {
  // Reset call counts
  callCounts['/api/users'] = 0;
  callCounts['/api/orders'] = 0;

  // Reset SDK
  indi.destroy();
  indi.init({
    apiKey: 'indi_2cFQNQDO-Ervz-zGRW-xCts-2eoEfibnVrmD',
    teamId: '017d549d-0278-4227-a91d-a74fbf6bb15d',
    defaults: {
      maxResponseTime: 500,
      expectedStatus: [200, 201],
    },
  });
  indi.watch('/api/users', { learningPeriod: 5, requiredThreshold: 0.8 });
  indi.watch('/api/orders', { learningPeriod: 5, requiredThreshold: 0.8 });

  resultPre.textContent = '(reset)';
  updateUI();
  console.log('%c[Demo] Reset complete!', 'color: #8b5cf6');
});

updateUI();
