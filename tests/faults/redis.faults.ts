import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CLOSED,
  OPEN,
  addToxic,
  get,
  record,
  ready,
  resetToxiproxy,
  settle,
  sleep,
  until,
} from './lib.ts';

/**
 * T4 and T5 (ADR-0052): Redis stops answering (a blackhole between the gateways and Redis). Fail-closed answers 503
 * RATE_LIMITER_UNAVAILABLE quickly and reports not ready; fail-open keeps serving under local limits and marks the
 * responses degraded. Both recover once Redis is reachable again. Times are recorded as measured.
 */
const RECOVERY_BOUND_MS = 30_000;

beforeEach(settle);
afterEach(resetToxiproxy);

const blackhole = () =>
  addToxic('redis', {
    name: 'blackhole',
    type: 'timeout',
    stream: 'upstream',
    attributes: { timeout: 0 },
  });

describe('Redis blackhole', () => {
  it('T4: fail-closed rejects within the command timeout, reports not ready, and recovers', async () => {
    await blackhole();
    const first = await get(CLOSED, '/orders/item');
    // The command timeout is 350 ms; allow generous slack for the client and container hops.
    const notReadyAfter = await until(async () => (await ready(CLOSED)).status === 503, 10_000);
    const during = await get(CLOSED, '/orders/item');
    await resetToxiproxy();
    const recoveredAfter = await until(
      async () => (await get(CLOSED, '/orders/item')).status === 200,
      RECOVERY_BOUND_MS,
    );
    const readyAfter = await until(
      async () => (await ready(CLOSED)).status === 200,
      RECOVERY_BOUND_MS,
    );
    record('T4', {
      firstFailureStatus: first.status,
      firstFailureCode: first.code,
      firstFailureMs: first.ms,
      timeToNotReadyMs: notReadyAfter,
      timeToFirst200AfterClearMs: recoveredAfter,
      timeToReadyAfterClearMs: readyAfter,
    });
    expect(first.status).toBe(503);
    expect(first.code).toBe('RATE_LIMITER_UNAVAILABLE');
    expect(first.ms, 'rejected within the command timeout plus slack').toBeLessThan(1500);
    expect(notReadyAfter, '/ready reflects the outage').toBeDefined();
    expect(during.status).toBe(503);
    expect(recoveredAfter, 'requests recover within the bound').toBeDefined();
    expect(readyAfter, '/ready recovers within the bound').toBeDefined();
  });

  it('T5: fail-open keeps serving under local limits, marked degraded, and recovers', async () => {
    await blackhole();
    const first = await get(OPEN, '/orders/item');
    const second = await get(OPEN, '/orders/item');
    const readiness = await ready(OPEN);
    await resetToxiproxy();
    const recoveredAfter = await until(async () => {
      const reply = await get(OPEN, '/orders/item');
      return reply.status === 200 && reply.headers.get('x-ratelimit-mode') !== 'degraded';
    }, RECOVERY_BOUND_MS);
    record('T5', {
      firstStatus: first.status,
      firstMode: first.headers.get('x-ratelimit-mode'),
      firstMs: first.ms,
      secondStatus: second.status,
      secondMode: second.headers.get('x-ratelimit-mode'),
      readyStatus: readiness.status,
      readyBody: readiness.body,
      timeToNonDegradedAfterClearMs: recoveredAfter,
    });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.headers.get('x-ratelimit-mode')).toBe('degraded');
    expect(readiness.status, 'fail-open stays ready').toBe(200);
    expect(recoveredAfter, 'decisions return to Redis within the bound').toBeDefined();
    await sleep(0);
  });

  it('T6: with token leasing, requests are served from held tokens during the outage, then the policy applies', async () => {
    const first = await get(CLOSED, '/leased/item'); // takes a lease of 10 tokens, uses 1
    await blackhole();
    const served: number[] = [];
    const times: number[] = [];
    for (let i = 0; i < 9; i++) {
      const reply = await get(CLOSED, '/leased/item');
      served.push(reply.status);
      times.push(reply.ms);
    }
    const exhausted = await get(CLOSED, '/leased/item'); // the held tokens are used up: Redis is needed
    await resetToxiproxy();
    const recoveredAfter = await until(
      async () => (await get(CLOSED, '/leased/item')).status === 200,
      RECOVERY_BOUND_MS,
    );
    record('T6', {
      firstStatus: first.status,
      servedFromLeaseDuringOutage: served.filter((s) => s === 200).length,
      slowestLeaseServedMs: Math.max(...times),
      afterLeaseStatus: exhausted.status,
      afterLeaseCode: exhausted.code,
      afterLeaseMs: exhausted.ms,
      timeToFirst200AfterClearMs: recoveredAfter,
    });
    expect(first.status).toBe(200);
    expect(served, 'nine more requests are served from the lease').toEqual(
      Array<number>(9).fill(200),
    );
    expect(
      Math.max(...times),
      'without a Redis call they are not delayed by the command timeout',
    ).toBeLessThan(300);
    expect(exhausted.status).toBe(503);
    expect(exhausted.code).toBe('RATE_LIMITER_UNAVAILABLE');
    expect(recoveredAfter, 'recovers within the bound').toBeDefined();
  });
});
