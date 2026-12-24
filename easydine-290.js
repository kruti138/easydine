import http from 'k6/http';
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';

// k6 reads this private, generated file at initialization. No credentials are
// sent to any host other than the loopback listener below.
const fixtures = JSON.parse(open('./.loadtest/fixtures.json'));
const base = 'http://127.0.0.1:3100';
if (fixtures.restaurants.length !== 5 || fixtures.restaurants.some(r => r.staff.length !== 9 || r.customers.length !== 49)) {
  throw new Error('Expected 5 restaurants with 9 staff and 49 customer sessions each');
}
const limited = new Counter('responses_429');
const serverErrors = new Counter('responses_5xx');
const timeouts = new Counter('request_timeouts');
const networkErrors = new Counter('network_errors');
const actions = new Counter('successful_actions');
const roleNames = ['owner', 'manager', 'kitchen', 'cashier', 'waiter', 'customer'];
// Optional addresses must already be assigned to the load-generator host.
// The API still applies its normal limits to the actual source IP.
const localIPs = (__ENV.LOADTEST_LOCAL_IPS || '').split(',').map(ip => ip.trim()).filter(Boolean);
if (localIPs.some(ip => !/^127(?:\.[0-9]{1,3}){3}$/.test(ip) ||
    ip.split('.').some(part => Number(part) > 255))) throw new Error('Use assigned IPv4 loopback addresses only');
const thresholds = { http_req_failed: ['rate<0.05'], http_req_duration: ['p(95)<2000'] };
for (const role of roleNames) thresholds['http_req_duration{role:' + role + '}'] = ['p(95)<2000'];
export const options = {
  ...(localIPs.length ? { localIPs } : {}),
  scenarios: {
    dining: {
      executor: 'ramping-vus', startVUs: 0,
      stages: [
        { duration: '2m', target: 290 },
        { duration: '5m', target: 290 },
        { duration: '2m', target: 0 },
      ],
      gracefulRampDown: '30s',
    },
  },
  thresholds,
  summaryTrendStats: ['avg', 'min', 'med', 'p(50)', 'p(95)', 'p(99)', 'max'],
  systemTags: ['status', 'method', 'name', 'scenario', 'check', 'error', 'error_code', 'expected_response'],
};

let orderNumber = 0;
let askedWater = false;
let billRequested = false;
let nextOrderAt = 0;

function request(method, path, role, name, headers, body) {
  const params = { headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    tags: { role, name }, timeout: '20s' };
  const res = method === 'GET' ? http.get(base + path, params)
    : http.post(base + path, body ? JSON.stringify(body) : null, params);
  if (res.status === 429) limited.add(1);
  if (res.status >= 500) serverErrors.add(1);
  if (res.status === 0) {
    if (res.error_code === 1050 || /timeout|timed out/i.test(res.error || '')) timeouts.add(1);
    else networkErrors.add(1);
  }
  const ok = check(res, { 'successful HTTP response': r => r.status >= 200 && r.status < 300 }, { role, name });
  if (!ok) return null;
  try { return res.json(); } catch { return null; }
}
function staffHeaders(staff) { return { Authorization: 'Bearer ' + staff.token }; }
function post(path, role, name, headers, body) {
  const result = request('POST', path, role, name, headers, body);
  if (result) actions.add(1, { role, action: name });
  return result;
}
function bucket(value) {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  return hash % 5;
}

export default function () {
  const index = (__VU - 1) % 58;
  const restaurant = fixtures.restaurants[Math.floor((__VU - 1) / 58)];
  if (!restaurant) throw new Error('VU outside fixture range');
  const root = '/api/public/r/' + restaurant.slug;
  if (index >= 9) {
    const customer = restaurant.customers[index - 9];
    const headers = { Cookie: customer.cookie };
    const session = root + '/session/' + customer.tableSessionId;
    if (billRequested) {
      request('GET', root + '/menu', 'customer', 'public menu', {});
      sleep(5 + Math.random() * 5);
      return;
    }
    const snapshot = request('GET', session, 'customer', 'customer session', headers);
    request('GET', root + '/menu', 'customer', 'public menu', {});
    const elapsed = Date.now() - exec.scenario.startTime;
    if (!snapshot) { sleep(2 + Math.random() * 3); return; }
    const orders = snapshot.orders || [];
    // Keep the same idempotency key on retries after an uncertain response.
    if (orderNumber < 3 && !billRequested && elapsed < 390000 && elapsed >= nextOrderAt) {
      const result = post(root + '/orders', 'customer', 'place order', headers, {
        tableSessionId: customer.tableSessionId,
        idempotencyKey: 'lt-' + fixtures.nonce.slice(0, 16) + '-' + __VU + '-' + orderNumber,
        items: [{ menuItemId: customer.menuItemId, quantity: 1 }],
      });
      if (result && result.order) { orderNumber++; nextOrderAt = elapsed + 30000 + Math.random() * 30000; }
    } else if (!askedWater && orders.length && !billRequested && elapsed < 390000) {
      const result = post(root + '/service-requests', 'customer', 'request water', headers,
        { tableSessionId: customer.tableSessionId, type: 'WATER' });
      if (result) askedWater = true;
    }
    if (!billRequested && orders.length && (orderNumber >= 3 || elapsed >= 390000) &&
        orders.every(o => ['SERVED', 'COMPLETED'].includes(o.status))) {
      const result = post(root + '/bill/request', 'customer', 'request bill', headers,
        { tableSessionId: customer.tableSessionId });
      if (result) billRequested = true;
    }
  } else {
    const staff = restaurant.staff[index];
    const headers = staffHeaders(staff);
    if (index === 0 || index === 1) {
      const role = index === 0 ? 'owner' : 'manager';
      request('GET', '/api/owner/overview?view=' + (index === 0 ? 'summary' : 'manager'), role, role + ' overview', headers);
    } else if (index === 2) {
      const queue = request('GET', '/api/kitchen/queue?includeCompleted=false', 'kitchen', 'kitchen queue', headers);
      let count = 0;
      for (const order of (queue && queue.orders) || []) {
        if (count >= 2) break;
        const transitions = { PENDING: 'accept', ACCEPTED: 'start-prep', PREPARING: 'ready' };
        const action = transitions[order.status];
        if (action) {
          post('/api/kitchen/orders/' + order.id + '/' + action, 'kitchen', 'kitchen ' + action, headers);
          count++;
        }
      }
    } else if (index === 3) {
      const overview = request('GET', '/api/cashier/overview', 'cashier', 'cashier overview', headers);
      let count = 0;
      for (const bill of (overview && overview.bills) || []) {
        if (count >= 2) break;
        if (bill.settlement && bill.settlement.canCollect && bill.settlement.outstanding > 0) {
          post('/api/cashier/bills/' + bill.id + '/pay', 'cashier', 'record synthetic cash', headers,
            { method: 'CASH', confirmed: true, expectedOutstanding: bill.settlement.outstanding });
          count++;
        }
      }
    } else {
      const overview = request('GET', '/api/waiter/overview', 'waiter', 'waiter overview', headers);
      let count = 0;
      for (const order of (overview && overview.readyOrders) || []) {
        if (count >= 2) break;
        if (bucket(order.id) === index - 4 && order.status === 'READY') {
          post('/api/waiter/orders/' + order.id + '/serve', 'waiter', 'serve order', headers);
          count++;
        }
      }
      for (const item of (overview && overview.serviceRequests) || []) {
        if (count >= 2) break;
        if (bucket(item.id) === index - 4 && ['PENDING', 'ACCEPTED', 'IN_PROGRESS'].includes(item.status)) {
          if (item.status === 'PENDING') {
            const accepted = post('/api/waiter/requests/' + item.id + '/accept', 'waiter', 'accept request', headers);
            if (!accepted) continue;
          }
          post('/api/waiter/requests/' + item.id + '/complete', 'waiter', 'complete request', headers);
          count++;
        }
      }
      for (const table of (overview && overview.tables) || []) {
        if (count >= 2) break;
        if (table.status === 'CLEANING' && table.visit_id && !table.releaseReason && bucket(table.id) === index - 4) {
          post('/api/waiter/tables/' + table.id + '/status', 'waiter', 'release table', headers,
            { status: 'AVAILABLE', visitId: table.visit_id });
          count++;
        }
      }
    }
  }
  sleep(2 + Math.random() * 3);
}

export function handleSummary(data) {
  const duration = data.metrics.http_req_duration && data.metrics.http_req_duration.values;
  const requests = data.metrics.http_reqs && data.metrics.http_reqs.values;
  const failed = data.metrics.http_req_failed && data.metrics.http_req_failed.values;
  const count = name => data.metrics[name] ? data.metrics[name].values.count : 0;
  const summary = { requests: requests && requests.count, requestsPerSecond: requests && requests.rate,
    p50Ms: duration && duration['p(50)'], p95Ms: duration && duration['p(95)'], p99Ms: duration && duration['p(99)'],
    failureRate: failed && failed.rate, http429: count('responses_429'), http5xx: count('responses_5xx'),
    timeouts: count('request_timeouts'), networkErrors: count('network_errors'), actions: count('successful_actions') };
  return { stdout: JSON.stringify(summary, null, 2) + '\n', '.loadtest/summary.json': JSON.stringify(data, null, 2) };
}
