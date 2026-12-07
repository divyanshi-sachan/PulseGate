import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CLOSED,
  Load,
  addToxic,
  breakerState,
  errorsIn,
  get,
  record,
  resetToxiproxy,
  settle,
  sleep,
  until,
} from './lib.ts';

/**
 * T3 (ADR-0052): every connection to one upstream stalls (a blackhole). Gates: its breaker opens, requests then fail fast
 * with CIRCUIT_OPEN and Retry-After, another upstream's route keeps answering 200 throughout, and the breaker closes after the
 * fault is removed. Times are recorded as measured.
 */
beforeEach(settle);
afterEach(resetToxiproxy);

describe('breaker under a blackhole', () => {
  it('T3: the breaker opens, fails fast, isolates other upstreams and recovers', async () => {
    const load = new Load(CLOSED, ['/payments/item', '/orders/item'], 20);
    await sleep(1000);
    const faultAt = load.now();
    await addToxic('payments', { name: 'blackhole', type: 'timeout', attributes: { timeout: 0 } });
    const openedAfter = await until(
      async () => (await breakerState(CLOSED, 'payments-service')) === 'open',
      15_000,
    );
    await sleep(1000);
    const failFast = await get(CLOSED, '/payments/item');
    const clearedAt = load.now();
    await resetToxiproxy();
    const closedAfter = await until(
      async () => (await breakerState(CLOSED, 'payments-service')) === 'closed',
      30_000,
    );
    await sleep(1500);
    const samples = await load.stop();

    const orders = samples.filter((s) => s.path === '/orders/item');
    const ordersErrors = errorsIn(orders, 0);
    const payments = samples.filter((s) => s.path === '/payments/item');
    const openCodes = payments.filter(
      (s) => s.at >= faultAt && s.at < clearedAt && s.code === 'CIRCUIT_OPEN',
    );
    record('T3', {
      requests: samples.length,
      timeToBreakerOpenMs: openedAfter,
      timeToBreakerClosedMs: closedAfter,
      failFastStatus: failFast.status,
      failFastCode: failFast.code,
      failFastRetryAfter: failFast.headers.get('retry-after'),
      failFastMs: failFast.ms,
      circuitOpenResponses: openCodes.length,
      otherUpstreamErrors: ordersErrors.length,
    });

    expect(openedAfter, 'breaker opened within the bound').toBeDefined();
    expect(closedAfter, 'breaker closed within the bound').toBeDefined();
    expect(failFast.status).toBe(503);
    expect(failFast.code).toBe('CIRCUIT_OPEN');
    expect(failFast.headers.get('retry-after')).not.toBeNull();
    expect(
      failFast.ms,
      'an open breaker fails fast, without waiting for the stalled upstream',
    ).toBeLessThan(200);
    expect(ordersErrors, 'another upstream is unaffected').toEqual([]);
  });
});
