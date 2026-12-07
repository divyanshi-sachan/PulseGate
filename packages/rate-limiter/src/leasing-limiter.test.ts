import { describe, expect, it } from 'vitest';
import {
  LeasingLimiter,
  LocalTokenBucketLimiter,
  type LeaseEvent,
  type LeaseGrant,
  type LeaseSource,
  type RateLimitPolicy,
} from './index.ts';

/** The shared bucket in memory, with the same arithmetic as the Lua script (ADR-0053). */
class FakeBucket implements LeaseSource {
  tokens: number;
  last: number;
  calls = 0;
  failNext = false;
  readonly #now: () => number;
  constructor(policy: RateLimitPolicy, now: () => number) {
    this.#now = now;
    this.tokens = policy.capacity;
    this.last = now();
  }
  lease(_key: string, policy: RateLimitPolicy, want: number, give: number): Promise<LeaseGrant> {
    this.calls++;
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('redis down'));
    }
    const now = this.#now();
    this.tokens = Math.min(
      policy.capacity,
      this.tokens + (Math.max(0, now - this.last) / 1000) * policy.refillRatePerSecond,
    );
    this.last = now;
    this.tokens = Math.min(policy.capacity, this.tokens + give);
    const granted = Math.min(want, Math.floor(this.tokens));
    this.tokens -= granted;
    return Promise.resolve({ granted, tokens: this.tokens });
  }
}

function setup(policy: RateLimitPolicy, opts: { maxKeys?: number } = {}) {
  let now = 1_000;
  const bucket = new FakeBucket(policy, () => now);
  const events: LeaseEvent[] = [];
  const exactCalls: string[] = [];
  const limiter = new LeasingLimiter({
    source: bucket,
    fallback: {
      consume: (key, p) => {
        exactCalls.push(key);
        return Promise.resolve(new LocalTokenBucketLimiter({ now: () => now }).consumeSync(key, p));
      },
    },
    now: () => now,
    onEvent: (e) => events.push(e),
    ...(opts.maxKeys === undefined ? {} : { maxKeys: opts.maxKeys }),
  });
  return {
    bucket,
    limiter,
    events,
    exactCalls,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const leased = (capacity: number, rate: number, size: number, ttlMs = 200): RateLimitPolicy => ({
  capacity,
  refillRatePerSecond: rate,
  lease: { size, ttlMs },
});

describe('LeasingLimiter (ADR-0053)', () => {
  it('serves a lease locally: one Redis call per `size` requests', async () => {
    const policy = leased(100, 0.001, 5);
    const { limiter, bucket, events } = setup(policy);
    for (let i = 0; i < 10; i++) expect((await limiter.consume('k', policy)).allowed).toBe(true);
    expect(bucket.calls).toBe(2);
    expect(events.filter((e) => e === 'fetched')).toHaveLength(2);
    expect(events.filter((e) => e === 'served_local')).toHaveLength(10);
    expect(bucket.tokens).toBe(90); // 10 tokens taken in two leases of 5
  });

  it('without `lease` in the policy it is exactly the unleased path', async () => {
    const policy = { capacity: 10, refillRatePerSecond: 1 };
    const { limiter, bucket, exactCalls } = setup(policy);
    await limiter.consume('k', policy);
    expect(bucket.calls).toBe(0);
    expect(exactCalls).toEqual(['k']);
  });

  it('never takes more than the capacity in one lease', async () => {
    const policy = leased(3, 0.001, 50);
    const { limiter, bucket } = setup(policy);
    await limiter.consume('k', policy);
    expect(bucket.tokens).toBe(0);
  });

  it('refuses when the shared bucket is empty and does not ask Redis again for each refused request', async () => {
    const policy = leased(2, 1, 2, 500);
    const { limiter, bucket } = setup(policy);
    expect((await limiter.consume('k', policy)).allowed).toBe(true);
    expect((await limiter.consume('k', policy)).allowed).toBe(true);
    expect((await limiter.consume('k', policy)).allowed).toBe(false); // fetch: nothing left
    const callsAfterFirstDenial = bucket.calls;
    for (let i = 0; i < 50; i++) expect((await limiter.consume('k', policy)).allowed).toBe(false);
    expect(bucket.calls).toBe(callsAfterFirstDenial); // cached denial, no Redis call
  });

  it('the cached denial ends no later than the next whole token and ttlMs', async () => {
    const policy = leased(1, 10, 1, 5_000); // a token every 100 ms
    const { limiter, bucket, advance } = setup(policy);
    expect((await limiter.consume('k', policy)).allowed).toBe(true);
    expect((await limiter.consume('k', policy)).allowed).toBe(false);
    const calls = bucket.calls;
    advance(99);
    expect((await limiter.consume('k', policy)).allowed).toBe(false);
    expect(bucket.calls).toBe(calls);
    advance(2); // 101 ms: the shared bucket has a token again
    expect((await limiter.consume('k', policy)).allowed).toBe(true);
    expect(bucket.calls).toBe(calls + 1);
  });

  it('a local denial reports a Retry-After inside the refill interval', async () => {
    const policy = leased(1, 2, 1, 5_000);
    const { limiter } = setup(policy);
    await limiter.consume('k', policy);
    const denied = await limiter.consume('k', policy);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBeGreaterThan(0);
    expect(denied.retryAfterMs).toBeLessThanOrEqual(500);
  });

  it('returns the unused tokens of an expired lease with the next Redis call', async () => {
    const policy = leased(10, 0.001, 5, 100);
    const { limiter, bucket, advance } = setup(policy);
    await limiter.consume('k', policy); // takes 5, uses 1
    expect(bucket.tokens).toBe(5);
    advance(101); // the lease has expired with 4 tokens left
    await limiter.consume('k', policy); // fetches 5 again, returning 4
    // 5 left + 4 given back − 5 granted again (the refill in 101 ms is negligible)
    expect(bucket.tokens).toBeCloseTo(4, 2);
  });

  it('sweep() returns the tokens of expired leases, once', async () => {
    const policy = leased(10, 0.001, 5, 100);
    const { limiter, bucket, advance } = setup(policy);
    await limiter.consume('k', policy);
    expect(bucket.tokens).toBe(5);
    await limiter.sweep();
    expect(bucket.tokens).toBe(5); // not expired yet: nothing returned
    advance(101);
    await limiter.sweep();
    expect(bucket.tokens).toBeCloseTo(9, 2);
    await limiter.sweep();
    expect(bucket.tokens).toBeCloseTo(9, 2); // not returned twice
  });

  it('close() returns every held token', async () => {
    const policy = leased(10, 0.001, 5, 10_000);
    const { limiter, bucket } = setup(policy);
    await limiter.consume('a', policy);
    expect(bucket.tokens).toBe(5);
    await limiter.close();
    expect(bucket.tokens).toBeCloseTo(9, 2);
    expect(limiter.stats()).toEqual({ keys: 0, heldTokens: 0 });
  });

  it('single flight: concurrent requests for one key share one Redis call', async () => {
    const policy = leased(100, 0.001, 20);
    const { limiter, bucket } = setup(policy);
    const decisions = await Promise.all(
      Array.from({ length: 20 }, () => limiter.consume('k', policy)),
    );
    expect(decisions.every((d) => d.allowed)).toBe(true);
    expect(bucket.calls).toBe(1);
  });

  it('propagates a Redis error to the caller (the resilient wrapper applies the policy)', async () => {
    const policy = leased(10, 1, 5);
    const { limiter, bucket } = setup(policy);
    bucket.failNext = true;
    await expect(limiter.consume('k', policy)).rejects.toThrow('redis down');
    expect((await limiter.consume('k', policy)).allowed).toBe(true); // recovers on the next call
  });

  it('keeps serving from held tokens while Redis is down, then surfaces the error', async () => {
    const policy = leased(100, 0.001, 3, 10_000);
    const { limiter, bucket } = setup(policy);
    await limiter.consume('k', policy); // fetch 3, use 1
    bucket.failNext = true;
    await limiter.consume('k', policy);
    await limiter.consume('k', policy); // the held tokens are used up
    await expect(limiter.consume('k', policy)).rejects.toThrow('redis down');
  });

  it('a failed call loses the tokens it was returning: never returns them twice', async () => {
    const policy = leased(10, 0.001, 5, 100);
    const { limiter, bucket, advance } = setup(policy);
    await limiter.consume('k', policy); // 5 taken, 4 left in the lease
    advance(101);
    bucket.failNext = true;
    await expect(limiter.consume('k', policy)).rejects.toThrow();
    const before = bucket.tokens;
    await limiter.consume('k', policy); // a fresh lease; the lost 4 are not returned now
    expect(bucket.tokens).toBeCloseTo(before - 5, 2);
  });

  it('holds at most maxKeys leases and returns the evicted lease’s tokens', async () => {
    const policy = leased(10, 0.001, 5, 10_000);
    const { limiter, bucket } = setup(policy, { maxKeys: 2 });
    await limiter.consume('a', policy);
    await limiter.consume('b', policy);
    await limiter.consume('c', policy); // evicts a
    await new Promise((resolve) => setImmediate(resolve));
    expect(limiter.stats().keys).toBe(2);
    // The fake is one bucket for every key: a took 5, b took 5, c got nothing; a's 4 unused tokens went back.
    expect(bucket.tokens).toBeCloseTo(4, 2);
  });
});

describe('LeasingLimiter safety property (ADR-0053)', () => {
  /** Several instances, random arrivals, one shared bucket: never above the exact bucket, never far below it. */
  function simulate(seed: number, instances: number, size: number) {
    let now = 0;
    let state = seed;
    const random = () => {
      state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
      return state / 4_294_967_296;
    };
    const policy = leased(50, 100, size, 50);
    const bucket = new FakeBucket(policy, () => now);
    const exact = new LocalTokenBucketLimiter({ now: () => now });
    const limiters = Array.from(
      { length: instances },
      () =>
        new LeasingLimiter({
          source: bucket,
          fallback: { consume: () => Promise.reject(new Error('unused')) },
          now: () => now,
        }),
    );
    return {
      policy,
      limiters,
      exact,
      bucket,
      random,
      advance: (ms: number) => (now += ms),
      now: () => now,
    };
  }

  it.each([[1], [2], [3], [4], [5]])(
    'seed %i: accepted ≤ exact bucket bound, and ≥ exact − instances × (size + 1)',
    async (seed) => {
      const instances = 3;
      const size = 5;
      const sim = simulate(seed, instances, size);
      const plain = { capacity: 50, refillRatePerSecond: 100 };
      let leasedAccepted = 0;
      let exactAccepted = 0;
      for (let step = 0; step < 3000; step++) {
        sim.advance(Math.floor(sim.random() * 4)); // 0-3 ms between arrivals: heavy overload
        const instance = sim.limiters[Math.floor(sim.random() * instances)];
        if (instance === undefined) throw new Error('unreachable');
        if ((await instance.consume('k', sim.policy)).allowed) leasedAccepted++;
        if (sim.exact.consumeSync('k', plain).allowed) exactAccepted++;
      }
      const span = sim.now();
      const upperBound = 50 + Math.floor((100 * span) / 1000); // C + ⌊ρ·span⌋: what ANY correct limiter can admit
      expect(leasedAccepted).toBeLessThanOrEqual(upperBound);
      expect(exactAccepted).toBeLessThanOrEqual(upperBound);
      expect(leasedAccepted).toBeGreaterThanOrEqual(
        exactAccepted - instances * (size + 1) - Math.ceil(span / 50) * 0,
      );
    },
  );
});
