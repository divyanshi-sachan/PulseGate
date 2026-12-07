import type { Redis } from 'ioredis';
import {
  LEASE_SCRIPT,
  LEASE_SHA1,
  TOKEN_BUCKET_SCRIPT,
  TOKEN_BUCKET_SHA1,
} from './redis-script.ts';
import type { RateLimitDecision, RateLimiter, RateLimitPolicy } from './types.ts';

/** Bucket key: the whole id is a Redis Cluster hash tag, so one bucket stays on one slot (ADR-0034). */
export function redisBucketKey(key: string): string {
  return `pulsegate:rl:v1:{${key}}`;
}

/** Derives the decision fields from the post-consume token balance, exactly like the local limiter. */
export function decisionFromTokens(
  allowed: boolean,
  tokens: number,
  policy: RateLimitPolicy,
): RateLimitDecision {
  const rate = policy.refillRatePerSecond;
  return {
    allowed,
    limit: policy.capacity,
    remaining: Math.floor(tokens),
    retryAfterMs: allowed ? 0 : Math.ceil(((1 - tokens) / rate) * 1000),
    resetAfterMs: Math.ceil(((policy.capacity - tokens) / rate) * 1000),
  };
}

/** What a lease call returns: whole tokens now held by the caller, and the shared bucket's tokens after the call. */
export interface LeaseGrant {
  granted: number;
  /** Tokens left in the shared bucket after the grant. */
  tokens: number;
}

/** Takes tokens out of a shared bucket (and puts unused ones back); implemented by Redis, faked in tests (ADR-0053). */
export interface LeaseSource {
  lease(key: string, policy: RateLimitPolicy, want: number, give: number): Promise<LeaseGrant>;
}

/** Shared token buckets in Redis (ADR-0005, ADR-0034). Every decision is one atomic script call. */
export class RedisTokenBucketLimiter implements RateLimiter, LeaseSource {
  readonly #redis: Redis;

  constructor(redis: Redis) {
    this.#redis = redis;
  }

  async lease(
    key: string,
    policy: RateLimitPolicy,
    want: number,
    give: number,
  ): Promise<LeaseGrant> {
    const args = [
      redisBucketKey(key),
      String(policy.capacity),
      String(policy.refillRatePerSecond),
      String(want),
      String(give),
    ];
    let reply: unknown;
    try {
      reply = await this.#redis.evalsha(LEASE_SHA1, 1, ...args);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('NOSCRIPT')) throw error;
      reply = await this.#redis.eval(LEASE_SCRIPT, 1, ...args);
    }
    if (!Array.isArray(reply) || reply.length !== 2) {
      throw new Error('Unexpected reply from the lease script');
    }
    const [granted, tokens] = reply as [unknown, unknown];
    return { granted: Number(granted), tokens: Number(tokens) };
  }

  async consume(key: string, policy: RateLimitPolicy): Promise<RateLimitDecision> {
    const args = [redisBucketKey(key), String(policy.capacity), String(policy.refillRatePerSecond)];
    let reply: unknown;
    try {
      reply = await this.#redis.evalsha(TOKEN_BUCKET_SHA1, 1, ...args);
    } catch (error) {
      // First use on this server (or after SCRIPT FLUSH): EVAL loads and caches the script.
      if (!(error instanceof Error) || !error.message.startsWith('NOSCRIPT')) throw error;
      reply = await this.#redis.eval(TOKEN_BUCKET_SCRIPT, 1, ...args);
    }
    if (!Array.isArray(reply) || reply.length !== 2) {
      throw new Error('Unexpected reply from the token-bucket script');
    }
    const [allowed, tokens] = reply as [unknown, unknown];
    return decisionFromTokens(allowed === 1, Number(tokens), policy);
  }
}
