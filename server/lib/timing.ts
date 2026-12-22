import { AsyncLocalStorage } from 'node:async_hooks';

type Stage = 'pool' | 'transaction' | 'context' | 'sql' | 'redis' | 'auth' | 'password' | 'gateway' | 'json' |
  'otpGenerate' | 'otpVerify' | 'otpSession' | 'otpRegistration';
export interface RequestTimingMetrics extends Partial<Record<Stage, number>> {
  databaseQueries?: number;
  databaseRoundTrips?: number;
  redisOperations?: number;
  databaseQueryDurationsMs?: number[];
  poolStatesAtAcquire?: Array<{ total: number; idle: number; waiting: number }>;
}

export function recordPoolState(total: number, idle: number, waiting: number): void {
  const metrics = requestTiming.getStore();
  metrics?.poolStatesAtAcquire?.push({ total, idle, waiting });
}

export const requestTiming = new AsyncLocalStorage<RequestTimingMetrics>();

export function recordDatabaseOperation(query = false): void {
  const metrics = requestTiming.getStore();
  if (!metrics) return;
  metrics.databaseRoundTrips = (metrics.databaseRoundTrips ?? 0) + 1;
  if (query) metrics.databaseQueries = (metrics.databaseQueries ?? 0) + 1;
}

export function recordRedisOperation(): void {
  const metrics = requestTiming.getStore();
  if (metrics) metrics.redisOperations = (metrics.redisOperations ?? 0) + 1;
}
export function addTime(stage:Stage, start:number) {
  const metrics = requestTiming.getStore();
  if (metrics) metrics[stage] = (metrics[stage] ?? 0) + performance.now() - start;
}
export async function timed<T>(stage:Stage, work:()=>Promise<T>): Promise<T> {
  if (!requestTiming.getStore()) return work();
  const start = performance.now();
  try { return await work(); } finally {
    const elapsed = performance.now() - start;
    addTime(stage, start);
    if (stage === 'sql') requestTiming.getStore()?.databaseQueryDurationsMs?.push(elapsed);
  }
}
