/** Opt-in token leasing for the Redis limiter (ADR-0053). */
export interface LeaseSettings {
  /** Tokens taken from the shared bucket per Redis call (at most the capacity). */
  size: number;
  /** How long an instance may hold a lease before returning what is left. */
  ttlMs: number;
}

export interface RateLimitPolicy {
  /** Maximum tokens; a new bucket starts full. */
  capacity: number;
  /** Tokens added per second. */
  refillRatePerSecond: number;
  /** Redis mode only; absent (the default) means one atomic Redis call per decision. */
  lease?: LeaseSettings | undefined;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** The policy capacity (for X-RateLimit-Limit). */
  limit: number;
  /** Whole tokens left after this request. */
  remaining: number;
  /** Time until the next token, 0 when allowed (for Retry-After). */
  retryAfterMs: number;
  /** Time until the bucket is full again (for X-RateLimit-Reset). */
  resetAfterMs: number;
  /** Set when a fail-open fallback decided instead of the shared limiter (ADR-0034). */
  degraded?: boolean;
}

/** Strategy interface: local and Redis implementations are interchangeable (ADR-0004, ADR-0005). */
export interface RateLimiter {
  consume(key: string, policy: RateLimitPolicy): Promise<RateLimitDecision>;
}
