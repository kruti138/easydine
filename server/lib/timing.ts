import { AsyncLocalStorage } from 'node:async_hooks';

type Stage = 'pool' | 'sql' | 'redis' | 'password' | 'gateway' | 'json';
export const requestTiming = new AsyncLocalStorage<Partial<Record<Stage,number>>>();
export function addTime(stage:Stage, start:number) {
  const metrics = requestTiming.getStore();
  if (metrics) metrics[stage] = (metrics[stage] ?? 0) + performance.now() - start;
}
export async function timed<T>(stage:Stage, work:()=>Promise<T>): Promise<T> {
  if (!requestTiming.getStore()) return work();
  const start = performance.now();
  try { return await work(); } finally { addTime(stage,start); }
}
