import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CLOSED,
  Load,
  addToxic,
  errorsIn,
  record,
  resetToxiproxy,
  settle,
  sleep,
  targetState,
  until,
} from './lib.ts';

/**
 * T1 and T2 (ADR-0052): one of three replicas becomes slow or resets connections. Gates: it is ejected within a bound, the
 * other replicas keep serving, and it is re-admitted after the fault is removed. Times are recorded as measured.
 */
const EJECT_BOUND_MS = 10_000;
const READMIT_BOUND_MS = 15_000;

beforeEach(settle);
afterEach(resetToxiproxy);

async function scenario(
  id: string,
  proxy: string,
  target: string,
  toxic: Parameters<typeof addToxic>[1],
) {
  const load = new Load(CLOSED, ['/orders/item'], 50);
  await sleep(1500); // baseline traffic through all three replicas
  const faultAt = load.now();
  await addToxic(proxy, toxic);
  const ejectedAfter = await until(
    async () => (await targetState(CLOSED, 'orders-service', target)) === 'ejected',
    EJECT_BOUND_MS,
  );
  const ejectedAt = load.now();
  await sleep(1500);
  const clearedAt = load.now();
  await resetToxiproxy();
  const readmittedAfter = await until(
    async () => (await targetState(CLOSED, 'orders-service', target)) === 'healthy',
    READMIT_BOUND_MS,
  );
  await sleep(2000);
  const samples = await load.stop();
  const settledAfterEjection = errorsIn(samples, ejectedAt + 1000, clearedAt);
  const servedBy: Record<string, number> = {};
  for (const s of samples.filter((x) => x.at >= ejectedAt + 1000 && x.at < clearedAt)) {
    servedBy[s.service ?? 'none'] = (servedBy[s.service ?? 'none'] ?? 0) + 1;
  }
  record(id, {
    toxic,
    requests: samples.length,
    clientErrors: errorsIn(samples, 0).length,
    errorsDuringFaultBeforeEjection: errorsIn(samples, faultAt, ejectedAt).length,
    errorsAfterEjection: settledAfterEjection.length,
    errorsAfterReadmission: errorsIn(samples, clearedAt + (readmittedAfter ?? 0) + 500).length,
    timeToEjectionMs: ejectedAfter,
    timeToReadmissionMs: readmittedAfter,
    servedByWhileEjected: servedBy,
  });
  return { ejectedAfter, readmittedAfter, settledAfterEjection, servedBy };
}

describe('replica faults', () => {
  it('T1: a replica 800 ms slower than the attempt timeout is ejected and later re-admitted', async () => {
    const r = await scenario('T1', 'orders-1', 't0', {
      name: 'slow',
      type: 'latency',
      attributes: { latency: 800 },
    });
    expect(r.ejectedAfter, 'ejected within the bound').toBeDefined();
    expect(r.readmittedAfter, 're-admitted within the bound').toBeDefined();
    expect(r.settledAfterEjection, 'no client errors once it is ejected').toEqual([]);
    expect(r.servedBy['replica-1'] ?? 0, 'the slow replica serves nothing while ejected').toBe(0);
    expect(r.servedBy['replica-2'] ?? 0).toBeGreaterThan(0);
    expect(r.servedBy['replica-3'] ?? 0).toBeGreaterThan(0);
  });

  it('T2: a replica that resets connections is ejected and the others keep serving', async () => {
    const r = await scenario('T2', 'orders-2', 't1', {
      name: 'reset',
      type: 'reset_peer',
      attributes: { timeout: 0 },
    });
    expect(r.ejectedAfter, 'ejected within the bound').toBeDefined();
    expect(r.readmittedAfter, 're-admitted within the bound').toBeDefined();
    expect(r.settledAfterEjection, 'no client errors once it is ejected').toEqual([]);
    expect(r.servedBy['replica-2'] ?? 0).toBe(0);
    expect(r.servedBy['replica-1'] ?? 0).toBeGreaterThan(0);
    expect(r.servedBy['replica-3'] ?? 0).toBeGreaterThan(0);
  });
});
