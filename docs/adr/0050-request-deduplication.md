# ADR-0050: Request deduplication (single-flight) for cache misses

- **Status:** Accepted (design; steps 1–2 implemented per `docs/plans/request-dedup.md`)
- **Date:** 2026-10-26
- **Source:** ADR-0049 (Q13: the measured stampede meets the rule). Plan `docs/plans/request-dedup.md` was approved
  with the user's decisions D1–D3.
- **Amends:** ADR-0036 (a new cache result and a fallback metric, step 2), ADR-0026 (new config defaults).

## Decision
- **Concurrent cache misses on the same cache key make one upstream call.**
  - The first miss is the **leader**: it fetches and stores as today.
  - Concurrent misses on the key are **waiters**: they wait for the leader's stored entry and are served from it.
  - The key is the existing cache key (route, method, raw path and query, partition, vary headers). Coalescing
    therefore never crosses clients on `scope: client` routes.
- **D1 (user):** a waiter served from the leader's entry is a new result, **`COALESCED`**:
  - `X-Cache: COALESCED` and `pulsegate_cache_requests_total{result="coalesced"}`;
  - a stats counter and a dashboard column;
  - the hit ratio stays hits ÷ (hits + misses) and is not inflated.
- **D2 (user), hand-off:** if the leader's fetch ends without storing because its client aborted or the upstream call
  failed, the waiters join again and one becomes the new leader. Each hand-off is still one upstream call. Waits are
  bounded by each waiter's own deadline.
- **Non-storable outcomes are never shared:** if the leader's response is not storable (e.g. `Set-Cookie`, `private`,
  a status outside the rules) or too large, every waiter fetches for itself, exactly as today.
- **Waiter deadline:** a waiter waits at most its request's remaining route deadline, and stops if its own client
  leaves. If the deadline passes, it gets a normalized 504 `UPSTREAM_TIMEOUT` and makes no upstream call.
- **D3 (user):** on by default for every cache-enabled route; `cache.coalesce: false` opts a route out.
- **Bounds (Claude-chosen defaults, configurable under `responseCache.coalesce`):**
  - `maxWaitersPerKey` 1,000;
  - `maxPendingKeys` 10,000 (keys being filled at once).
  - Beyond either, requests behave as today (an upstream call each), and the fallback is counted.
- **Unchanged:** the pipeline order (auth → rate limit → cache), storability and size rules, streaming to the leader's
  client, and retries and breakers (they apply to the leader's upstream call only).

## Implementation shape
- `InflightFills` in `packages/cache` (step 1). `join(key)` returns one of:
  - `leader` with an idempotent `settle(outcome)`;
  - `waiter` with `wait(signal)`;
  - `none` with a reason (`waiter_limit` | `key_limit`).
- Settling removes the key before the waiters are resolved, so a hand-off `join` finds it free. The leader settles in a
  `finally`, so no fill can outlive its request. Settling is idempotent, and a key is freed only by its own fill's
  settle, so an old leader can never remove a newer fill. (A mutation found an earlier extra guard for that case to
  be unreachable; it was removed.)
- A waiter's `wait` resolves with the leader's outcome, or with `cancelled` when its signal aborts. A cancelled waiter
  frees its slot.

## Alternatives considered
- **Count coalesced responses as hits (D1b):** simpler, but it inflates the hit ratio with responses that were never
  stored before the request arrived.
- **Detach the leader's upstream call from its client (D2b):** fewer calls on aborts, but a deeper change to the
  streaming path.
- **Opt-in per route (D3b):** more conservative, but stampede protection would exist only where someone remembered to
  configure it. Sharing is limited to what the cache would store and serve anyway.
- **Stale-while-revalidate:** changes freshness semantics; deferred (ADR-0049 option 2).

## Consequences
- **Waiters receive the body only once the leader's download has finished** (no streaming to waiters). That is bounded
  by `maxResponseBytes`.
- **Expected effect (measured in step 4):** the Q13 herd goes from 151 upstream calls per refill to 1, and a burst of N
  from N to 1 when the response is storable.

## Gateway integration (step 2, 2026-10-27)
- **Where:** the cache-miss path in `apps/gateway/src/app.ts`, after auth and rate limiting. A request loops: a hit is
  served as before; otherwise `fills.join(key, request.id)` makes it the leader, a waiter, or neither (limits).
- **Leader settlement:** the capture settles the fill (`stored` with the very entry it stored, `not_storable` at
  `begin`, `too_large`); a thrown error or `onBodyError` settles `aborted` or `failed`. A safety net on the response's
  `close` (deferred one turn so a body that finished cleanly settles as stored first) settles `aborted`/`failed` for
  every other path, such as the client leaving mid-body, which has no callback of its own.
- **Waiters** are served exactly like a hit (status, cached headers, `Age`) with `X-Cache: COALESCED`. The log line
  has `cacheStatus: "coalesced"` and `coalescedWith` (the leader's request ID). They make no attempts.
- **Deadline:** a waiter waits at most its remaining route deadline. A request that waited (a hand-off leader, or a
  waiter that falls back) passes its start time to the proxy (`ForwardRequest.startedAtMs`), so its upstream deadline
  counts from the request start: waiting plus fetching never exceeds one `timeoutMs`. Requests that never waited keep
  the previous behaviour (the deadline starts at the forward call).
- **Metrics:** `pulsegate_cache_requests_total{result="coalesced"}` and
  `pulsegate_cache_coalesce_fallbacks_total{reason}` (ADR-0036's table). `Gateway.coalescing.stats()` exposes
  pending keys and waiters for tests and gauges.
- **Stats window, admin contract and dashboard (step 3, 2026-10-31):** see below.

## Verified
- 12 socket tests (`apps/gateway/test/coalesce.test.ts`): 8 concurrent misses → 1 upstream call, 7 `COALESCED` + 1
  `MISS`, identical bodies, metrics and log agree; then a plain `HIT`. No sharing across clients; rate limiting still
  applies to waiters; `Set-Cookie`, oversized and upstream-error responses are never shared; hand-off after the
  leader's client leaves (before and after headers); no extension of the route deadline; per-route opt-out; the waiter
  and key bounds count their fallbacks. They wait on the gateway's own waiter count, not on sleeps, except the deadline
  test, which uses real time with a margin.
- 5 gateway mutations, all caught (82 in total): the key ignoring the client, coalesced counted as a hit, a
  non-storable response not announced, waiting extending the deadline, and the leader safety net removed.
- A bug the tests caught on the first run: `AbortSignal.timeout` needs an integer, and the new deadline arithmetic
  produced fractions for every request. Fixed with `Math.ceil`.

## Stats window, admin contract and dashboard (step 3, 2026-10-31)
- `StatsWindow` counts `cache.coalesced` per route (one more counter per bucket: **66,300 B per route series**, up from
  66,180 B; `pnpm bench:stats` re-measured, the dashboard plan's formula and ADR-0037/0038 updated).
- **Rates:** `cacheCoalescedRate` = coalesced ÷ (hit + miss + coalesced). A coalesced request is a lookup that did not hit,
  so it **is in the hit ratio's denominator** (hit ratio = hit ÷ (hit + miss + coalesced)); bypasses stay out as before,
  and the bypass rate's denominator gains the coalesced requests. Contract (`cache.coalesced`, `cacheCoalescedRate`),
  fixtures, the gateway and the Cache screen (a "Coalesced" figure next to the hit ratio) changed together.
- **Verified:** stats-math and window unit tests, a socket test (8 concurrent requests, then a hit: counters
  `{hit 1, miss 1, coalesced 7}`, coalesced rate 7/9, hit ratio 1/9), the dashboard Cache screen test; 2 mutations
  (the gateway not recording coalesced requests; coalesced requests missing from the lookup denominator), both caught
  (the mutation suite is now at 105).

## Q13 re-run with deduplication (step 4, 2026-10-31)
Report `benchmarks/reports/20261031T052933Z-apple-m5-full.{md,json}` (full profile, Apple M5 via Docker Desktop, gateway
limited to 2 CPUs / 512 MiB, local, not a production claim; the tree had uncommitted changes, which the report records).
All 78 correctness gates passed. The numbers, copied from the report:

| scenario | before (ADR-0049, report `20261024T…`) | after |
|---|---|---|
| cold-key burst of 50, 3 repetitions | 50 upstream calls | **1** upstream call, 49 `COALESCED` |
| cold-key burst of 200, 3 repetitions | 200 upstream calls (origin peak 128, the pool cap) | **1** upstream call, 199 `COALESCED`, origin peak 1 |
| expiry herd, 500 rps, 300 ms upstream, TTL 2 s | median 151 calls per refill (29 refills), origin peak 128 | **median 1, max 1** (33 refills, 33 calls), origin peak 1; 4,780 requests coalesced, 0 hand-offs |
| control, 1 ms upstream | median 2 per refill (max 4) | median 1, max 1 (38 refills, 38 calls); 48 coalesced, 0 hand-offs |

- **The gates changed with the feature** (fixed in `docs/plans/request-dedup.md` §4): bursts must make exactly 1 upstream
  call and k6's `COALESCED` count must be N − 1; per refill, upstream calls ≤ refills + counted hand-offs; k6 `COALESCED`
  = the `/metrics` coalesced delta. The old "upstream calls = N" gate stays for runs recorded as
  `requestDeduplication: false` in their metadata (the generator and its tests keep both).
- **Latency side:** waiters take the leader's time. Across all 200 responses of the 200-burst the report shows p50 / p99
  of 308.1 / 313.2 ms (first repetition; the upstream delay is 300 ms); before, the 72 requests beyond the pool cap needed
  a second round trip (MISS p99 about 618–674 ms). In the herd, the leader's MISS p50 / p99 was 306.5 / 310.2 ms and HIT
  p50 / p99 0.3 / 2.3 ms.
- **Not measured here:** memory cost of waiters (the pre-implementation measurement could not resolve it either, ADR-0049)
  and a run on the Linux runner (item 5).

