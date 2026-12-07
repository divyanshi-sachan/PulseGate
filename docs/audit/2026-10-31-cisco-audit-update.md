# PulseGate: Technical Audit for a Cisco SDE Resume (updated 2026-10-31)

Update of the first audit. Labels: **VERIFIED** (I saw the code and ran the test or read a measurement taken in this
repo), **PARTIAL** (implemented, a measurement is missing), **NOT BUILT**. Anything not yet committed is marked
*uncommitted*: at the time of writing, work after item 1 step (b) is in the working tree only.

## 1. What changed since the first audit

| First-audit gap | Now | Status |
|---|---|---|
| No load balancing or health checks | Multiple targets per upstream, round-robin or least-connections, passive ejection, active health checks with hysteresis, one probe per target, admin API and dashboard table (ADR-0051) | VERIFIED (tests, 7 mutations); *uncommitted from step c* |
| Cache stampede unmeasured after the fix | Q13 re-run (full profile): 50- and 200-request bursts → **1** upstream call; expiry herd median **1** call per refill (was 151); 78 gates passed (ADR-0050) | VERIFIED, local Docker run; *uncommitted* |
| No fault-injection recovery suite | Toxiproxy suite T1–T6, pinned by digest, torn down on every exit path (ADR-0052) | VERIFIED, one local run |
| Redis round trip on every limited request | Opt-in token leasing (`rateLimit.lease`), tokens deducted from Redis before use, so never above the exact bucket (ADR-0053) | VERIFIED: 20× fewer Redis script calls (local, one run) |
| No tracing / client request IDs never accepted | W3C `traceparent` propagation, per-attempt spans, OTLP/HTTP export (hand-written, not the OpenTelemetry SDK), opt-in `server.acceptRequestId` (ADR-0054) | PARTIAL: unit and socket tests only; no real Jaeger export run, no overhead figure |
| No capacity / soak numbers | Tooling only: dispatch workflow (3 repeats), aggregator with variance, soak scenario (ADR-0055) | PARTIAL: **no Linux results exist** |

## 2. Scale
About 13.3k lines of tracked non-test source (more once the uncommitted files are added), 56 ADR files (0001–0055), 41
commits between 2026-10-23 and 2026-10-31, **717 passing tests** (54 files, with Docker; `REQUIRE_REDIS_TESTS=1 pnpm check`),
**119 hand-written mutations**, all caught after two stale entries were repaired. No LICENSE file, no coverage tooling.
`app.ts` grew to 1,143 lines.

## 3. New measured results (all local: Apple M5, Docker Desktop 29.6.1; single runs, not baselines)

**Replica failover** (`pnpm test:failover`): 3 mock replicas, 200 rps with up to 3 attempts, one replica SIGKILLed at 6 s.
4,000 requests, **0 client errors**, ejected 57 ms after the kill (the driver polls every 50 ms), no attempt reached the
dead replica after ejection, p99 30.7 ms. The gateway sent 17 attempts to the dead replica before ejection (3 plus
attempts already in flight), all retried on survivors.

**Fault suite** (`pnpm test:faults`, Toxiproxy):

| | measured |
|---|---|
| T1 800 ms latency on 1 of 3 replicas | ejected in 384 ms, re-admitted in 774 ms, 0 client errors |
| T2 connection resets on 1 of 3 replicas | ejected in 108 ms, re-admitted in 821 ms, 0 client errors |
| T3 blackhole on a single-target upstream | breaker open in 331 ms, closed 2,040 ms after clearing, fail-fast 503 `CIRCUIT_OPEN` in 4 ms with `Retry-After`, 0 errors on the other upstream |
| T4 Redis blackhole, fail-closed | 503 `RATE_LIMITER_UNAVAILABLE` in 359 ms, `/ready` 503, first 200 117 ms after clearing |
| T5 Redis blackhole, fail-open | 200 with `X-RateLimit-Mode: degraded`, non-degraded 125 ms after clearing |
| T6 same, with leasing | 9 requests served from the lease in ≤ 5.2 ms each, then 503 after 354 ms |

A negative control (ejection disabled) made T1 and T2 fail, so the gates can fail. "Packet loss" is not claimed:
Toxiproxy models resets and blackholes only.

**Cache deduplication** (report `benchmarks/reports/20261031T052933Z-apple-m5-full`): 50-burst 50 → 1 calls, 200-burst
200 → 1, herd 151 → 1 per refill (33 refills, 4,780 coalesced, 0 hand-offs), origin peak in-flight 128 → 1.

**Token leasing** (K8 full profile, report `benchmarks/reports/20261031T060322Z-apple-m5-full`, 20 gates passed): at 500 rps
through 2 gateways, Redis script calls fell **20.0×** (37,502 → 1,878, lease size 20) with p50 / p99 0.62 / 3.11 ms →
0.55 / 2.57 ms; admission accuracy: 139 accepted inside the derived interval [133, 139] (unleased: 139 in [139, 139]).

**Coverage** (`pnpm test:coverage`, v8, gateway and package sources, tests excluded, dashboard not included): statements
94.72 %, branches 88.12 %, functions 96.66 %, lines 96.3 % over the 717-test run.

**Earlier results stand** (overhead +0.1–0.6 ms p50 / +2–3 ms p99 at 250–1,000 rps; Redis timeout 50 → 350 ms).

## 4. Remaining weaknesses (honest list)
- **Single event loop per process**; the knee is still unknown (ramp to 4,000 rps did not reach it). Linux tooling exists, no runs.
- **Tracing has no overhead figure.** Leasing's 20× is one local run.
- **Tracing is a small hand-written OTLP exporter**, not the OpenTelemetry SDK (a deviation from the decision, recorded in ADR-0054); the HTTP export itself was never exercised against a collector.
- **Auth runs before the limiter** (required pipeline order); **IPv6 is limited per address**; **breaker, cache, stats and local limiter are per instance**; route matching is a linear scan.
- **No TLS termination or mTLS.**
- **`handle` in `app.ts` is long** and mixes stages; it grew with dedup, leasing and tracing. Splitting it is still the best quick refactor.
- **Benchmarks are laptop-in-VM**; the failover and fault numbers are single runs. The CI jobs `failover` and `Faults` have not run on GitHub yet.
- Active checks and passive ejection can both fire; a target re-admitted by a check skips `ejectionMs` (documented).
- Leased routes report an approximate `X-RateLimit-Remaining`, and a request served from a lease does not prove Redis is up.
- Not built: capacity compose with CPU pinning, stepped knee scenario, soak verdict inside the report.

## 5. Updated resume bullets (ranked)

1. **Distributed rate limiter** (VERIFIED): Redis Lua token bucket with Redis server time, explicit fail-open/closed; two instances share one budget (exactly 30 of 100 admitted); Redis timeout tuned 50 → 350 ms after correlating event-loop stalls with fail-closed errors. *Add:* opt-in token leasing that never exceeds the exact bucket (tokens are deducted before use), verified with a 3-instance randomized overload test and real Redis; **Redis script calls cut 20× at 500 rps over 2 instances (local, one run), accepted count inside the derived interval.**
2. **Resilience** (VERIFIED): per-upstream breakers with generation-tagged permits, deadline-aware retries, plus **per-replica passive ejection and active health checks**; a replica killed under 200 rps produced 0 client errors in a local Docker run, and the Toxiproxy suite recovered from latency, resets, blackholes and a Redis outage within measured times (milliseconds to seconds, local).
3. **Streaming reverse proxy and harness** (VERIFIED, local): unchanged overhead numbers; 717 tests and a 119-case mutation suite gate CI.
4. **Cache stampede** (now VERIFIED, local): measured 151 upstream calls per refill, implemented single-flight coalescing with hand-off and deadlines, re-measured **1 call per refill** and 1 call per 200-request burst.
5. **Fault injection** (VERIFIED, one run): Toxiproxy scenarios with pre-registered correctness gates and a negative control.
6. **Observability** (PARTIAL): W3C trace context propagation with per-attempt spans, off by default, hand-written OTLP exporter; no overhead number.
7. The remaining bullets from the first audit (security hardening, stats window, graceful lifecycle, dashboard, ADR-driven process, real-API validation) are unchanged.

Do not claim: single-instance capacity, tracing overhead, Linux numbers.

## 6. Interview framing
- Say "local container benchmark" for every latency and recovery number; each of the new ones is one run.
- Be ready to explain: why leasing can only under-admit, why the failover test saw 17 attempts instead of 3, why a negative control matters, why the dedup gates changed with the feature.

## 7. Still to do before applications
1. Commit the working tree (the user commits) and add a LICENSE.
2. Run the Linux capacity/soak workflow (3 repeats) and publish only what the reports contain.
3. Run the `failover` and `Faults` CI jobs once on GitHub.
4. Split `handle` in `app.ts`; export to a real collector once to verify tracing.
