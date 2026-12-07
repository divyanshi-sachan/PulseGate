# ADR-0053: Redis token leasing (opt-in)

- **Status:** Accepted (implemented and measured once, locally)
- **Date:** 2026-10-31
- **Source:** the 2026-10-31 audit (one Redis round trip per request) and `docs/plans/portfolio-improvements.md` §4, D5 (off by default).
- **Amends:** ADR-0005/0034 (Redis limiter), ADR-0026 (new route setting), ADR-0036 (new metric).

## Decision
- **Config:** per route, `rateLimit.lease: { size, ttlMs }` (`ttlMs` default 200, 10-10,000; `size` ≥ 1 and ≤ the route's `capacity`).
  Off unless set. Rejected unless `rateLimit.mode` is `redis`.
- **Lua `LEASE_SCRIPT`:** refills from the Redis server clock, adds returned tokens (capped at capacity), then removes
  `min(want, floor(tokens))` whole tokens from the **shared** bucket, atomically.
- **`LeasingLimiter`** (`packages/rate-limiter`) wraps the Redis limiter for routes that opt in; other routes take the
  unchanged exact path. A request is served from the held tokens without a Redis call. When they run out or are `ttlMs`
  old, the instance fetches a new lease; leftovers of the expired one go back in the same call (and on `sweep()` every
  second, and on shutdown).
- **Safety:** tokens leave Redis *before* they are used, so the instances together **never admit more than the exact
  bucket** (`C + ⌊ρ·span⌋`). The error is one-sided: under-admission, because tokens held by one instance cannot be used by
  another. Stated bound: at most `instances × (size + 1)` tokens below the exact count (the `+1` is a cached denial,
  which lasts at most until the next whole token).
- **Details that keep it safe:** concurrent requests for a key share one fetch; tokens being returned are removed locally
  *before* the call so a failed call loses them instead of returning them twice; the lease map is bounded
  (`rateLimit.maxBuckets`, LRU, evicted tokens returned best effort); a refused request is cached locally so an overloaded
  key does not cost a Redis call per 429.
- **Failure policy unchanged:** a Redis error propagates to the resilient wrapper (open/closed). With leases an outage is
  invisible until the held tokens run out (T6).
- **Approximate headers:** `X-RateLimit-Remaining` on leased routes is the shared count at the last Redis contact plus the
  local lease, so it is approximate; a local 429 estimates `Retry-After` from the last Redis answer.
- **Metric:** `pulsegate_rate_limit_lease_events_total{event}` (6 fixed event names, no route or key).
- **Readiness caveat:** a request served from a lease does not prove Redis is up; `/ready` still pings Redis itself.

## Verified
- 19 `LeasingLimiter` unit tests on a fake clock and an in-memory bucket (including a 3-instance randomized overload
  property: never above `C + ⌊ρ·span⌋`, never more than `instances × (size + 1)` below the exact limiter), 6 real-Redis
  script tests, 4 gateway tests with real Redis (two instances never exceed the bucket, script calls drop from ~100 to ~10
  per 100 requests at size 10, tokens handed back on shutdown, T6 outage), config tests, and fault-suite scenario **T6**
  (6/6 fault scenarios pass): nine requests served from the lease during a Redis blackhole in ≤ 5.2 ms each, then 503
  `RATE_LIMITER_UNAVAILABLE` after 354 ms (the command timeout).
- 11 mutations, all caught: a lease serving an undeducted token, leftovers not returned, returned twice, unbounded map,
  leasing on without opt-in, denials not cached, no single flight, script without deduction, uncapped return, leasing not
  wired, tokens not handed back at shutdown.
## Measured (K8, full profile, Apple M5 via Docker Desktop, 2 gateways + Redis; one run, not a baseline)
Report `benchmarks/reports/20261031T060322Z-apple-m5-full.md`; all 20 correctness gates passed.

| window (500 rps, 60 s measured, 2 instances) | Redis script calls (whole window) | latency p50 / p99 | redis CPU avg |
|---|---|---|---|
| leases off | 37,502 (one per request) | 0.62 / 3.11 ms | 3.7 % |
| leases on, size 20 | 1,878 | 0.55 / 2.57 ms | 1.9 % |

- **Redis script calls fell 20.0× (37,502 → 1,878)**, as `size` 20 predicts; the latency and CPU differences are
  informational (single run).
- **Admission accuracy** (shared subject, C = 20, ρ = 4/s, 40 rps over 2 instances, lease size 2): leased accepted 139 inside the
  derived interval [133, 139] (the lower end includes the stated slack of `instances × (size + 1)` = 6); the unleased run
  accepted 139 inside [139, 139]. In this run leasing lost no tokens.
- The report's per-1000 column divides whole-window calls by measured-phase requests, so it is labelled accordingly; use the
  20.0× ratio of equal-length windows.
