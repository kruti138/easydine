import { performance } from 'node:perf_hooks';

const baseUrl = process.env.PHASE6_BASE_URL || 'http://127.0.0.1:3000';
const parsedBaseUrl = new URL(baseUrl);
if (!['localhost', '127.0.0.1', '::1'].includes(parsedBaseUrl.hostname)) {
  throw new Error('This harness is restricted to a local EasyDine server. No remote or production load is allowed.');
}

const paths = (process.env.PHASE6_GET_PATHS || '/api/health,/api/public/restaurants')
  .split(',').map((path) => path.trim()).filter(Boolean);
const bearerToken = process.env.PHASE6_BEARER_TOKEN;
const repetitions = Math.max(30, Number(process.env.PHASE6_REPETITIONS || 30));
const stopP95Ms = Number(process.env.PHASE6_STOP_P95_MS || 5000);
const stopErrorRate = Number(process.env.PHASE6_STOP_ERROR_RATE || 0.05);
const headers = bearerToken ? { authorization: `Bearer ${bearerToken}` } : {};

const percentile = (values, p) => values[Math.min(values.length - 1, Math.ceil(values.length * p) - 1)] ?? 0;
const summarize = (rows) => {
  const latencies = rows.map((row) => row.ms).sort((a, b) => a - b);
  const succeeded = rows.filter((row) => row.ok).length;
  const statuses = Object.fromEntries([...new Set(rows.map((row) => row.status))].map((status) => [status, rows.filter((row) => row.status === status).length]));
  return {
    requests: rows.length,
    succeeded,
    failed: rows.length - succeeded,
    errorRate: rows.length ? (rows.length - succeeded) / rows.length : 0,
    minMs: Number((latencies[0] ?? 0).toFixed(1)),
    p50Ms: Number(percentile(latencies, 0.5).toFixed(1)),
    p95Ms: Number(percentile(latencies, 0.95).toFixed(1)),
    maxMs: Number((latencies.at(-1) ?? 0).toFixed(1)),
    statusCounts: statuses,
  };
};

async function request(path) {
  const started = performance.now();
  try {
    const response = await fetch(new URL(path, baseUrl), { headers, signal: AbortSignal.timeout(15000) });
    await response.arrayBuffer();
    return { ok: response.ok || response.status === 429, status: response.status, ms: performance.now() - started };
  } catch (error) {
    return { ok: false, status: error?.name || 'network-error', ms: performance.now() - started };
  }
}

async function runBatch(path, concurrency) {
  const rows = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, repetitions) }, async () => {
    while (next < repetitions) {
      const index = next++;
      rows[index] = await request(path);
    }
  }));
  return rows;
}

console.log(JSON.stringify({ baseUrl, paths, repetitions, concurrencyLevels: [10, 25, 50, 100], note: 'GET-only local harness; 429 responses are counted as expected throttling, not failures.' }));
for (const concurrency of [10, 25, 50, 100]) {
  for (const path of paths) {
    const result = summarize(await runBatch(path, concurrency));
    console.log(JSON.stringify({ concurrency, path, ...result }));
    if (result.errorRate > stopErrorRate || result.p95Ms > stopP95Ms) {
      console.error(`STOP: threshold exceeded at concurrency ${concurrency} for ${path}`);
      process.exitCode = 2;
      process.exit();
    }
  }
}
