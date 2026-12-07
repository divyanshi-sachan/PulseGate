import { startTestRedis } from '@pulsegate/testing';
import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { LocalTokenBucketLimiter, redisBucketKey, RedisTokenBucketLimiter } from '../src/index.ts';

/**
 * Real-Redis tests for the Lua token bucket (ADR-0005, ADR-0034). They use the Redis server clock, so
 * they rely on short real waits and high refill rates instead of fake time (documented exception).
 */
const redis = await startTestRedis();
const clients: Redis[] = [];
afterAll(async () => {
  for (const client of clients) client.disconnect();
  await redis?.stop();
}, 30_000);

function client(): Redis {
  if (redis === undefined) throw new Error('unreachable: suite is skipped without Redis');
  const c = new Redis(redis.url);
  clients.push(c);
  return c;
}

let keySeq = 0;
const freshKey = () => `test-route:client:c${String(++keySeq)}`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(redis === undefined)(
  'RedisTokenBucketLimiter against real Redis (ADR-0034)',
  () => {
    it('matches the local limiter decision for decision on a full drain', async () => {
      const key = freshKey();
      const remote = new RedisTokenBucketLimiter(client());
      const local = new LocalTokenBucketLimiter({ now: () => 0 });
      const policy = { capacity: 3, refillRatePerSecond: 0.001 };
      for (let i = 0; i < 4; i++) {
        const [r, l] = [await remote.consume(key, policy), local.consumeSync(key, policy)];
        expect({ allowed: r.allowed, remaining: r.remaining, limit: r.limit }).toEqual({
          allowed: l.allowed,
          remaining: l.remaining,
          limit: l.limit,
        });
      }
    });

    it('refills fractional tokens using the server clock and caps at capacity', async () => {
      const key = freshKey();
      const limiter = new RedisTokenBucketLimiter(client());
      const policy = { capacity: 3, refillRatePerSecond: 20 };
      for (let i = 0; i < 3; i++) await limiter.consume(key, policy);
      expect((await limiter.consume(key, policy)).allowed).toBe(false);
      await sleep(80); // 20/s × 0.08 s ≈ 1.6 tokens
      expect((await limiter.consume(key, policy)).allowed).toBe(true);
      await sleep(400); // far more than capacity
      expect((await limiter.consume(key, policy)).remaining).toBe(2);
    });

    it('allows exactly `capacity` of 1,000 concurrent calls across 5 connections', async () => {
      const key = freshKey();
      const limiters = Array.from({ length: 5 }, () => new RedisTokenBucketLimiter(client()));
      const policy = { capacity: 100, refillRatePerSecond: 0.001 };
      const decisions = await Promise.all(
        Array.from({ length: 1000 }, (_, i) => {
          const limiter = limiters[i % 5];
          if (limiter === undefined) throw new Error('unreachable');
          return limiter.consume(key, policy);
        }),
      );
      expect(decisions.filter((d) => d.allowed)).toHaveLength(100);
    });

    it('stores one hash-tagged key with a TTL bounded by the refill time', async () => {
      const key = freshKey();
      const c = client();
      await new RedisTokenBucketLimiter(c).consume(key, { capacity: 5, refillRatePerSecond: 10 });
      const redisKey = redisBucketKey(key);
      expect(redisKey).toBe(`pulsegate:rl:v1:{${key}}`);
      expect(await c.hgetall(redisKey)).toMatchObject({ tokens: '4' });
      const ttl = await c.pttl(redisKey);
      // One token missing at 10/s = 100 ms to refill, plus the 1 s margin.
      expect(ttl).toBeGreaterThan(1000);
      expect(ttl).toBeLessThanOrEqual(1100);
    });

    it('never expires a bucket before it would have refilled to capacity', async () => {
      const key = freshKey();
      const c = client();
      const limiter = new RedisTokenBucketLimiter(c);
      const policy = { capacity: 5, refillRatePerSecond: 10 };
      for (let i = 0; i < 5; i++) await limiter.consume(key, policy); // drained: full again after 500 ms
      const ttl = await c.pttl(redisBucketKey(key));
      // Time to full (500 ms) + 1 s margin, minus at most a few ms of test latency.
      expect(ttl).toBeGreaterThan(1450);
      expect(ttl).toBeLessThanOrEqual(1500);
      // Still drained inside the refill window: expiry can't hand out a fresh, full bucket early.
      expect((await limiter.consume(key, policy)).allowed).toBe(false);
    });

    it('reloads the script after SCRIPT FLUSH (NOSCRIPT fallback)', async () => {
      const c = client();
      const limiter = new RedisTokenBucketLimiter(c);
      const policy = { capacity: 2, refillRatePerSecond: 1 };
      await limiter.consume(freshKey(), policy);
      await c.script('FLUSH');
      expect((await limiter.consume(freshKey(), policy)).allowed).toBe(true);
    });

    describe('lease script (ADR-0053)', () => {
      const policy = { capacity: 10, refillRatePerSecond: 0.001 };

      it('deducts the granted tokens from the SHARED bucket before they are used', async () => {
        const key = freshKey();
        const limiter = new RedisTokenBucketLimiter(client());
        const grant = await limiter.lease(key, policy, 4, 0);
        expect(grant.granted).toBe(4);
        expect(grant.tokens).toBeCloseTo(6, 2);
        // An exact decision on the same bucket sees the deduction (6 left, 1 consumed).
        expect((await limiter.consume(key, policy)).remaining).toBe(5);
      });

      it('grants only whole tokens that exist: min(want, floor(tokens))', async () => {
        const key = freshKey();
        const limiter = new RedisTokenBucketLimiter(client());
        expect((await limiter.lease(key, policy, 100, 0)).granted).toBe(10);
        const empty = await limiter.lease(key, policy, 5, 0);
        expect(empty.granted).toBe(0);
        expect(empty.tokens).toBeLessThan(1);
      });

      it('takes returned tokens back into the bucket, capped at the capacity', async () => {
        const key = freshKey();
        const limiter = new RedisTokenBucketLimiter(client());
        await limiter.lease(key, policy, 10, 0); // drained
        const back = await limiter.lease(key, policy, 0, 4);
        expect(back.granted).toBe(0);
        expect(back.tokens).toBeCloseTo(4, 2);
        const capped = await limiter.lease(key, policy, 0, 100);
        expect(capped.tokens).toBeCloseTo(10, 2); // never above the capacity
      });

      it('refills from the server clock like the exact script', async () => {
        const key = freshKey();
        const limiter = new RedisTokenBucketLimiter(client());
        const fast = { capacity: 5, refillRatePerSecond: 50 };
        await limiter.lease(key, fast, 5, 0);
        await sleep(80); // 50/s × 0.08 s ≈ 4 tokens
        const grant = await limiter.lease(key, fast, 5, 0);
        expect(grant.granted).toBeGreaterThanOrEqual(3);
        expect(grant.granted).toBeLessThanOrEqual(5);
      });

      it('reloads the script after SCRIPT FLUSH (NOSCRIPT fallback)', async () => {
        const c = client();
        const limiter = new RedisTokenBucketLimiter(c);
        await limiter.lease(freshKey(), policy, 1, 0);
        await c.script('FLUSH');
        expect((await limiter.lease(freshKey(), policy, 1, 0)).granted).toBe(1);
      });

      it('concurrent leases from many connections never exceed the capacity in total', async () => {
        const key = freshKey();
        const limiters = Array.from({ length: 5 }, () => new RedisTokenBucketLimiter(client()));
        const grants = await Promise.all(
          Array.from({ length: 200 }, (_, i) => {
            const limiter = limiters[i % 5];
            if (limiter === undefined) throw new Error('unreachable');
            return limiter.lease(key, policy, 3, 0);
          }),
        );
        const total = grants.reduce((sum, g) => sum + g.granted, 0);
        expect(total).toBe(10);
      });
    });
  },
);
