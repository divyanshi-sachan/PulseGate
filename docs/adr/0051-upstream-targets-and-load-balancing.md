# ADR-0051: Upstream targets, load balancing and passive outlier ejection

- **Status:** Accepted (design; steps (a) configuration + `TargetSet` and (b) proxy integration, metrics and socket tests
  implemented. Active health checks, admin contract/dashboard and the Docker failover test follow, per
  `docs/plans/portfolio-improvements.md` §2)
- **Date:** 2026-10-31
- **Source:** the 2026-10-31 audit (no load balancing across replicas) and the approved plan. D1 of the plan: the
  circuit breaker stays per upstream.
- **Amends:** ADR-0013 (an upstream can list several targets), ADR-0026 (new defaults), ADR-0036 (new metrics, step b).

## Context
An upstream had exactly one `baseUrl`. A service with several replicas could only be reached through an external load
balancer, and one bad replica could not be routed around. The service-level breaker (ADR-0024) can't help with a single
bad replica among healthy ones: the healthy replicas' successes keep resetting its consecutive-failure count.

## Decision
- **Config.** An upstream defines **exactly one** of `baseUrl` (as before) or `targets: [baseUrl, …]` (1–32, no
  duplicates). Every target follows the `baseUrl` rules of ADR-0013/0019 (http/https, no credentials, query or
  fragment). New per-upstream settings, all optional:
  - `loadBalancing: round-robin | least-connections` (default `round-robin`);
  - `outlierEjection: { consecutiveFailures: 5, ejectionMs: 30000, maxEjectedPercent: 50 }`;
  - `healthCheck: { path, intervalMs: 5000, timeoutMs: 1000, unhealthyThreshold: 2, healthyThreshold: 2 }`, off unless
    `path` is set. `path` must be an absolute path with no query, fragment, empty or `.`/`..` segments, and
    `timeoutMs < intervalMs`. It is a **fixed, configured path on a configured target**, never anything derived from a
    request (SSRF).
- **Target ids are `t0, t1, …` (configuration order).** They are bounded by the configuration, so they are safe metric
  labels, unlike hostnames or URLs (ADR-0036's cardinality rule).
- **Selection (`TargetSet` in `packages/reliability`).** Round-robin walks a rotating cursor over the targets that may
  take traffic. Least-connections picks the fewest in-flight attempts, with ties in rotation order. A retry **avoids the
  target that just failed** when another can serve.
- **Passive ejection.** `consecutiveFailures` failed attempts in a row eject a target for `ejectionMs`. Failures are
  counted by the breaker's rules (ADR-0024): connection errors, timeouts and configured 5xx; **never** 4xx, client
  aborts or `CIRCUIT_OPEN`, which settle as `neutral` (they neither count nor reset). A success resets the count.
  Never more than `maxEjectedPercent` of the targets, and **never the last one that is not ejected** (so a single target
  is never ejected).
- **Re-admission.** When `ejectionMs` is over, a target is `probing`: exactly one request at a time may use it. A
  success makes it healthy; a failure ejects it again for a full period. This avoids sending a full share of traffic to
  a replica that is still down. It is checked lazily, so ejection needs no timers.
- **Nothing can serve normally** (every target ejected, or probing with the probe busy): the target ejected longest ago
  is used anyway (a **forced probe**), instead of refusing every request. Whether the whole upstream is unusable is the
  breaker's job.
- **The circuit breaker stays per upstream (D1).** Passive ejection handles one bad replica; the breaker handles the
  service failing as a whole. Both use the same failure classification.
- **Backward compatibility.** The resolved config keeps `baseUrl`, `origin` and `basePath` as aliases of `targets[0]`
  until the proxy uses targets (step b removes them). Existing configs and tests are unchanged.

## Alternatives considered
- **One breaker per target:** simpler to reason about locally, but it multiplies breaker state, metrics and the admin
  surface, and the service-level protection (stop hammering a failing service) would still be needed.
- **Re-admit with full traffic after the ejection time (Envoy-style counters):** simpler, but a replica that is still
  down would take a full share of requests (and fail them) every `ejectionMs`; a single probe limits that to one request.
- **Refuse requests when every target is ejected:** turns a possibly transient replica problem into guaranteed errors.

## Verified so far (step a)
- **Config:** 6 new tests plus all 75 existing ones: defaults, ids, normalization, exactly-one-of, empty/duplicate/
  too-many targets, invalid target URLs, ejection bounds, health-check path rules (9 unsafe paths) and timeout < interval.
  *Found by a test:* the first path pattern accepted `//evil`, which is ambiguous as a request path; empty segments are
  now rejected.
- **`TargetSet`:** 20 deterministic tests on a fake clock: rotation, least-connections ties and skew, exclusion,
  single-settle, ejection thresholds, neutral outcomes, `maxEjectedPercent`, the last-target rule, probe-at-a-time,
  probe success/failure/neutral, the forced pick and reporting.
- **6 mutations**, all caught: ejected target still picked, unbounded probes, neutral counted as failure, no
  `maxEjectedPercent` limit, a retry reusing the failed target, and non-consecutive failures ejecting.

## Consequences
- Metrics and the admin contract gain targets in later steps (ADR-0036 table rows, `upstreams[].targets[]`).
- The Docker failover test (kill one of three replicas under load) reports errors and time to ejection; its
  correctness gates are fixed in the plan, its numbers are reported as measured.

## Proxy integration (step b, 2026-10-31)
- **Registry:** `UpstreamRegistry` builds one undici `Pool` per target (128 connections each, `connectionsPerTarget`) and
  one `TargetSet` per upstream, driven by the same injected reliability clock as the breakers (`breakerClock`). The
  config aliases (`baseUrl`/`origin`/`basePath` of `targets[0]`) are gone; the admin API still shows the first target's URL
  until step (d).
- **One lease per attempt, paired with the breaker permit** (`ProxyService.#begin`): after the breaker allows an
  attempt, the target is chosen (the previous attempt's target is excluded on a retry) and the lease settles together with
  the permit, exactly once: success → success, failure → failure, **release (client left, gateway-decided error) →
  neutral**. So the target and the breaker always classify an attempt identically (ADR-0024), and a target's in-flight
  count lasts until the response body finishes, which is what least-connections needs.
- **Metrics (ADR-0036 table):** `pulsegate_upstream_target_requests_total{upstream,target,outcome}`,
  `pulsegate_upstream_target_ejections_total{upstream,target}`, `pulsegate_upstream_target_state{upstream,target,state}`.
  `target` is validated against the configured ids (anything else becomes `unknown`). A state change logs
  `upstream target state changed` (upstream, target, from, to) at warn level.
- **Verified (11 socket tests, real replicas):**
  - 300 sequential requests over 3 targets → exactly 100 each.
  - Least-connections keeps traffic off a target holding a request (1 vs 10 + 10).
  - A 503 target is ejected after exactly 3 failures: it receives 3 requests, clients see 3 503s, the rest alternate over
    the others; metrics, the state gauge and the log agree, and the service breaker stayed closed.
  - Upstream 404s never eject. Four abandoned client requests never eject (counted as `aborted`).
  - A refused-connection target is ejected after 3 failures while every client request succeeds through retries.
  - A retry lands on another target (also when least-connections would prefer the failed one, in both the status and the
    connection-error paths); a hung target is cut by the attempt timeout and retried elsewhere within 1.5 s.
  - Re-admission: no traffic while ejected; after the ejection time a probe succeeds and the target is healthy again
    (`healthy→ejected`, `ejected→probing`, `probing→healthy`).
- **5 more mutations, all caught (93 in total):** retry reusing the target after a status or an error, a client abort
  counted as failure, leases never settled, and the ejection clock ignored. *Two of them first survived:* round-robin
  already rotates away from the failed target in my first retry tests, so they could not tell whether the exclusion
  worked. The least-connections tests above (a busy target vs a failed one) are the ones that can.

## Active health checks (step c, 2026-10-31)
- **`HealthChecker`** (`packages/reliability`): every `intervalMs`, one probe per target, **never two in flight for the same
  target**. `unhealthyThreshold` failed probes in a row flip a target to down, `healthyThreshold` successes in a row to up
  (a probe that agrees with the current verdict resets the opposing streak); only flips are reported. A rejected probe is a
  failed probe. The timer is `unref()`ed, `stop()` is final, and a verdict arriving after `stop()` is dropped.
- **The probe** (`UpstreamRegistry`): `GET <target basePath><healthCheck.path>` on that target's own pool, with `timeoutMs`
  as total, headers and body timeout; any 2xx is healthy, the body is discarded unread. The path and target come only from
  validated config, no request header or URL reaches it, and no `Authorization` is sent (tested).
- **Verdicts** go to `TargetSet.reportCheck`: down ejects a healthy target under the same limits as passive ejection
  (`maxEjectedPercent`, never the last non-ejected one) and ejects a probing target again; up makes an ejected or probing
  target healthy at once, without waiting for `ejectionMs`. Passive ejection and checks therefore cooperate: a replica that
  starts failing is ejected by whichever notices first, and the checks can re-admit it before the timer would.
- **Lifecycle:** `startHealthChecks()` runs in `Gateway.start()` (public and idempotent for tests that listen directly);
  `close()`/`destroy()` stop the checks before the pools close.
- **Metric:** `pulsegate_upstream_target_checks_total{upstream,target,result}` (`healthy | unhealthy`; ADR-0036 row).
- **Verified:** 6 `HealthChecker` unit tests, 3 `reportCheck` tests, 5 socket tests (ejected before any client traffic
  reaches the sick replica and re-admitted after recovery; a blip shorter than the threshold does nothing; a slow check
  counts as failed; only `/healthz` is requested; nothing is probed after shutdown), 5 mutations (98 in total).
  *One mutation survived at first:* the replica could not see probes after shutdown because the pools were closed, so
  the test now counts probes in the metrics too.

## Admin contract and dashboard (step d, 2026-10-31)
- `GET /admin/api/upstreams` replaces `baseUrl` with `loadBalancing`, `activeHealthCheck` and `targets[]`
  (`id`, `url`, `state`, `inFlight`, `consecutiveFailures`, `ejections`, `ejectedRemainingMs`). The plan said
  `ejectedUntil`; a monotonic timestamp means nothing to a browser, so the contract carries the **time left** in
  milliseconds (null unless ejected). `url` is the validated config URL (no credentials or query), as `baseUrl` was.
  This amends ADR-0038's upstream entry; contract, fixtures, gateway and dashboard changed together.
- The Upstreams screen lists a targets table per upstream; state is text plus a shape, never colour alone.
- **Verified:** a socket test ejects one of two real replicas and reads the state, URL and exact remaining time (fake
  clock) through the admin API, parsed with the shared contract; a dashboard test renders a healthy and an ejected
  target. 2 mutations (state constant, remaining time wrong), both caught (100 in total).

## Docker failover test (step e, 2026-10-31)
- **What:** `pnpm test:failover` (`scripts/failover.sh` + `scripts/failover-driver.ts`, stack `docker-compose.replicas.yml`,
  config `config/routes.replicas.yaml`): three mock replicas behind one upstream (round-robin, `consecutiveFailures: 3`,
  active check every 1 s), 200 rps of GETs with `maxAttempts: 3`, replica 2 killed (SIGKILL) at 6 s of a 20 s run. The
  stack is torn down on every exit path; the CI job `failover` runs it.
- **Pre-registered gates (correctness only):** G1 the killed target is ejected within 5 s of the kill; G2 once ejected, its
  failed-attempt counter stops growing; G3 in the last 5 s every request succeeded and none was served by the killed
  replica; G4 both survivors kept serving. Errors, time to ejection and latency are reported, not gated.
- **One local run** (Apple M5, Docker Desktop 29.6.1, Node 26.4.0 in the images; **a single run, not a baseline, not
  published as a performance number**): 4,000 requests, 0 client errors; ejected 57 ms after the kill (this is the
  polling resolution of the driver, 50 ms); the last response from the killed replica was at 5,994 ms, before the kill;
  all four gates held; p50 2.9 ms, p99 30.7 ms, max 187 ms. The raw file is `benchmarks/reports/raw/failover-*.json`
  (git-ignored, like the other raw results).
- **What the 17 failed attempts mean:** the gateway sent 17 attempts to the dead replica, not 3. At 200 rps, requests
  already leased to the target when the third failure ejected it still fail (a refused connection takes a few
  milliseconds). All 17 were retried on a survivor, which is why clients saw 0 errors. The bound is "3 + attempts in
  flight at that moment", not 3.
- **Not covered:** the mutation suite (this is a Docker-level test), and a kill that *hangs* instead of refusing
  connections; that is the Toxiproxy suite's T1/T3 (ADR-0052).

