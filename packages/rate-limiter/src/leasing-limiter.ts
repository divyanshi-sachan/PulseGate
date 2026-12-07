import { decisionFromTokens, type LeaseSource } from './redis-limiter.ts';
import type { RateLimitDecision, RateLimiter, RateLimitPolicy } from './types.ts';

/**
 * Token leasing in front of the Redis limiter (ADR-0053), opt-in per route through `rateLimit.lease`.
 *
 * An instance takes `size` tokens out of the SHARED bucket in one atomic Redis call and serves requests from them
 * locally until they are used up or the lease is `ttlMs` old. Tokens are deducted from Redis BEFORE they are used, so
 * the instances together never admit more than the exact bucket would; the error is one-sided (under-admission),
 * because tokens held by one instance cannot be used by another meanwhile. Unused tokens of an expired lease are
 * returned with the next Redis contact for that key, on sweeps and on close.
 *
 * - **Denials are cached too:** a request refused by Redis makes the next ones for that key refuse locally for at most
 *   the time until the next whole token (and at most `ttlMs`), so an overloaded key does not cost a Redis call per
 *   rejected request.
 * - **Single flight:** concurrent requests for one key share one Redis call.
 * - **At most once:** tokens being returned are removed locally before the call; if the call fails they are lost, never
 *   counted twice (losing tokens is under-admission, double counting would be over-admission).
 * - **Bounded:** at most `maxKeys` leases, least recently used evicted (their tokens are returned best-effort).
 * - A Redis error propagates to the caller (the resilient wrapper applies the fail-open/fail-closed policy); until the
 *   held tokens run out, an outage is invisible.
 */
export type LeaseEvent =
  'served_local' | 'denied_local' | 'fetched' | 'fetched_empty' | 'returned' | 'dropped';

export interface LeasingLimiterOptions {
  /** Where leases come from (Redis in production). */
  source: LeaseSource;
  /** Used for policies without `lease`: exactly the unleased behaviour. */
  fallback: RateLimiter;
  /** Max held leases (LRU eviction beyond it). */
  maxKeys?: number;
  /** Monotonic milliseconds (default `performance.now`). */
  now?: () => number;
  /** Counted for metrics; never carries a key. */
  onEvent?: (event: LeaseEvent) => void;
  /** Max tokens returned per `sweep()` call, bounding the Redis work of one sweep. */
  maxReturnsPerSweep?: number;
}

interface Lease {
  remaining: number;
  expiresAt: number;
  /** Shared bucket tokens at the last contact, and when that was. */
  sharedTokens: number;
  contactAt: number;
  /** Refuse locally until this time (0 = no cached denial). */
  denyUntil: number;
  policy: RateLimitPolicy;
}

/** Waiters re-check after a shared fetch at most this often before falling back to one exact call. */
const MAX_WAITS = 3;

export class LeasingLimiter implements RateLimiter {
  readonly #source: LeaseSource;
  readonly #fallback: RateLimiter;
  readonly #maxKeys: number;
  readonly #now: () => number;
  readonly #onEvent: ((event: LeaseEvent) => void) | undefined;
  readonly #maxReturnsPerSweep: number;
  readonly #leases = new Map<string, Lease>();
  readonly #pending = new Map<string, Promise<void>>();

  constructor(options: LeasingLimiterOptions) {
    this.#source = options.source;
    this.#fallback = options.fallback;
    this.#maxKeys = options.maxKeys ?? 100_000;
    this.#now = options.now ?? (() => performance.now());
    this.#onEvent = options.onEvent;
    this.#maxReturnsPerSweep = options.maxReturnsPerSweep ?? 100;
  }

  /** Held leases, for gauges and tests. */
  stats(): { keys: number; heldTokens: number } {
    let heldTokens = 0;
    for (const lease of this.#leases.values()) heldTokens += lease.remaining;
    return { keys: this.#leases.size, heldTokens };
  }

  async consume(key: string, policy: RateLimitPolicy): Promise<RateLimitDecision> {
    const settings = policy.lease;
    if (settings === undefined) return this.#fallback.consume(key, policy);

    for (let waits = 0; waits <= MAX_WAITS; waits++) {
      const now = this.#now();
      const lease = this.#leases.get(key);
      if (lease !== undefined) {
        if (lease.expiresAt > now && lease.remaining >= 1) {
          this.#touch(key, lease);
          lease.remaining -= 1;
          this.#onEvent?.('served_local');
          return decisionFromTokens(true, lease.sharedTokens + lease.remaining, policy);
        }
        if (lease.denyUntil > now) {
          this.#touch(key, lease);
          this.#onEvent?.('denied_local');
          return this.#localDenial(lease, policy, now);
        }
      }
      const pending = this.#pending.get(key);
      if (pending !== undefined) {
        await pending; // a failed shared fetch rejects every waiter: the same outage, the same policy
        continue;
      }
      const fetch = this.#fetch(key, policy, settings.size, settings.ttlMs, lease);
      this.#pending.set(
        key,
        fetch.finally(() => {
          this.#pending.delete(key);
        }),
      );
      await this.#pending.get(key);
    }
    // Many requests kept racing for the same key: decide this one exactly (one Redis call, never over-admits).
    return this.#fallback.consume(key, {
      capacity: policy.capacity,
      refillRatePerSecond: policy.refillRatePerSecond,
    });
  }

  /** Returns the tokens of expired leases (bounded per call) and forgets leases that no longer matter. */
  async sweep(): Promise<void> {
    const now = this.#now();
    let budget = this.#maxReturnsPerSweep;
    const returns: Promise<void>[] = [];
    for (const [key, lease] of this.#leases) {
      if (lease.expiresAt > now) continue;
      if (lease.remaining >= 1 && budget > 0) {
        budget--;
        returns.push(this.#giveBack(key, lease));
      } else if (lease.remaining >= 1) {
        this.#onEvent?.('dropped');
        lease.remaining = 0;
      }
      if (lease.denyUntil <= now) this.#leases.delete(key);
    }
    await Promise.allSettled(returns);
  }

  /** Shutdown: returns every held token, best effort, so a restarting instance does not strand them. */
  async close(): Promise<void> {
    const returns: Promise<void>[] = [];
    let budget = this.#maxReturnsPerSweep;
    for (const [key, lease] of this.#leases) {
      if (lease.remaining >= 1 && budget-- > 0) returns.push(this.#giveBack(key, lease));
    }
    this.#leases.clear();
    await Promise.allSettled(returns);
  }

  async #fetch(
    key: string,
    policy: RateLimitPolicy,
    size: number,
    ttlMs: number,
    previous: Lease | undefined,
  ): Promise<void> {
    // Leftovers of the previous lease ride along with this call. They are removed first, so a failed call loses them
    // (under-admission) instead of risking that they are returned twice.
    const give = previous === undefined ? 0 : previous.remaining;
    if (previous !== undefined) previous.remaining = 0;
    const want = Math.min(size, policy.capacity);
    const grant = await this.#source.lease(key, policy, want, give);
    if (give > 0) this.#onEvent?.('returned');
    const now = this.#now();
    const empty = grant.granted < 1;
    this.#onEvent?.(empty ? 'fetched_empty' : 'fetched');
    const lease: Lease = {
      remaining: grant.granted,
      expiresAt: now + ttlMs,
      sharedTokens: grant.tokens,
      contactAt: now,
      denyUntil: empty
        ? now +
          Math.min(
            ttlMs,
            Math.max(1, Math.ceil(((1 - grant.tokens) / policy.refillRatePerSecond) * 1000)),
          )
        : 0,
      policy,
    };
    this.#leases.delete(key);
    this.#leases.set(key, lease);
    this.#evict();
  }

  #localDenial(lease: Lease, policy: RateLimitPolicy, now: number): RateLimitDecision {
    // Tokens the shared bucket has probably gained since the last contact, kept below one (we are refusing).
    const gained = ((now - lease.contactAt) / 1000) * policy.refillRatePerSecond;
    const estimate = Math.min(0.999, Math.max(0, lease.sharedTokens + gained));
    return decisionFromTokens(false, estimate, policy);
  }

  #touch(key: string, lease: Lease): void {
    this.#leases.delete(key);
    this.#leases.set(key, lease);
  }

  #evict(): void {
    while (this.#leases.size > this.#maxKeys) {
      const oldest = this.#leases.entries().next();
      if (oldest.done) return;
      const [key, lease] = oldest.value;
      this.#leases.delete(key);
      if (lease.remaining >= 1) void this.#giveBack(key, lease);
    }
  }

  async #giveBack(key: string, lease: Lease): Promise<void> {
    const give = lease.remaining;
    lease.remaining = 0; // at most once
    if (give < 1) return;
    try {
      await this.#source.lease(key, lease.policy, 0, give);
      this.#onEvent?.('returned');
    } catch {
      this.#onEvent?.('dropped'); // the tokens are lost: under-admission, never over-admission
    }
  }
}
