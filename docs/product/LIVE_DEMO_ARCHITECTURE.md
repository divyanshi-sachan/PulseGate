# PulseGate: Live Demo Architecture (revision 4)

Revision 4 adds five refinements (pool-size measurement matrix with budgets and a go/no-go rule, per-target recovery
proof, the exact cooling-clock event, request-record feasibility, pool operations). Revision 3 added four clarifications (Prometheus counter scoping, the complete breaker cleanup state machine, a data-category
retention table, and pool exhaustion/recovery) and nine isolation gates. Revision 2 addressed the earlier review: session isolation is now designed so that **no earlier visitor's state or metrics can
appear in a later session**, with a proof obligation (verification before reuse), explicit per-signal filtering rules,
and tests. Nothing here exists yet.

Goal: visitors run six scenarios against a **real PulseGate** and controlled mock upstreams; every number comes from the
gateway; safe, and cheap to run.

## 1. Constraints from the current code (verified)
- **Static config.** Route ids, upstream ids and clients are loaded at start. A new id cannot be created at runtime.
- **Admin API is read-only**; nothing resets a breaker, bucket, cache or stats window, and this plan adds nothing that does.
- **State that survives a visit, by signal:**

| Signal | Keyed by | Lifetime after the last request | Observable per set? |
|---|---|---|---|
| Stats window (admin `stats`, `upstreams`) | route id, upstream id | **300 s** rolling window in 10 s buckets (a bucket is dropped when it leaves the window) | yes, per id |
| Breaker | upstream id | state stays; **`consecutiveFailures` does not decay with time** (only a success resets it); open -> half-open by time | yes (`upstreams`: state, consecutiveFailures, halfOpenInFlight) |
| Target ejection / health | upstream id + target | `ejected` -> `probing` lazily, **`healthy` only after a successful request or check** | yes (`upstreams.targets[]`) |
| Cache entries | cache key = `[routeId, method, partition, rawPath, rawQuery, vary]` | until TTL, then dead on read; swept every 60 s | **no per-set entry count** (the admin `cache` usage is gateway-wide); isolation is by key (route id differs) and by time (TTL) |
| Local limiter bucket | `routeId:client-or-ip` | refills continuously; a full bucket is swept | not directly; bounded by time (refill) |
| Prometheus counters | labels `route`, `upstream`, `target` (bounded) | **cumulative since process start, never reset** | yes, by label, as **deltas** only |
| Mock upstream counters | path (`/_stats`) | cumulative | yes, as deltas |
| Process-wide effects (CPU, event loop, GC, global cache bytes) | none | n/a | **not isolatable**: never shown as session data |

- **Payload size.** Idle `stats` is about 2.9 KB per route (measured by serialising 300 idle routes: 859 KB). Polling the
  whole window for hundreds of lane routes every 2 s is wasteful, so the plan adds read-only **filters** to the admin
  endpoints (section 8).
- Gateway memory in benchmark runs: 60-85 MiB (container peak, local).

## 2. Options considered
| | A. One shared sandbox | B. Gateway container per session | **C. Lanes and generations on a shared sandbox (recommended v1)** |
|---|---|---|---|
| Isolation | none | strongest | per lane-generation: disjoint ids for route, upstream, key, bucket, cache keys, stats |
| Reset | restart | destroy | lease a different, **verified-clean** set |
| Ops cost | lowest | orchestrator, cold starts, ~100 MB per session | one VM, generated config |
| Honesty | real gateway | real gateway | real gateway, shared process (latency not isolated; disclosed) |
Container-per-session (B) stays a later swap behind the same BFF interface.

## 3. Components
```
Browser ──HTTPS──> Caddy ──> playground-api (BFF, new) ──internal──> sandbox gateway (:8080)
 (site + SPA)                  holds admin token, demo keys            admin :9090 / ops :9091 internal only
                               scenario catalogue, leases, quotas      └──> mock upstreams (3 replicas + fault routes)
                               pollers (admin, ops /metrics, mock /_stats)
```
The sandbox gateway's public port is reachable only from the BFF. The sandbox network has no internet egress.

## 4. Lane sets, generations and leasing (the isolation design)
**Id pool.** A deploy-time script (`scripts/gen-sandbox-config.ts`) generates `N` lanes x `G` generations of **disjoint id
sets**. Set `(k, g)` owns a manifest of exactly: routes `L{k}g{g}-route|cache|limit|retry|breaker` (prefix `/l{k}g{g}/...`),
upstreams `L{k}g{g}-orders` (3 targets) and `L{k}g{g}-flaky` (1 target; serves the `retry` and `breaker` routes), and one demo client key. Health checks are **not**
enabled on lane upstreams (fewer hidden timers); passive ejection is. No id is shared between sets, and **a set has at most one
live lease** (an invariant the BFF enforces with a compare-and-set on the set's lease token). Initial sizing is **provisional**: `N = 12`,
`G = 4` (48 sets) until the measurement matrix of section 4d passes its go/no-go rule. Heap for stats, **computed from the dashboard formula, not measured**: 240 routes and 96 upstreams ≈
(242 x 64.7 KiB + 96 x 60.9 KiB) ≈ 21 MiB; verified with the `pnpm bench:stats` shapes before launch. Generation
rotation (`g -> g+1 mod G`) spreads reuse; it is not the safety argument.

**Manifest check.** Each set has a manifest (its 5 route ids, 2 upstream ids, 4 target ids). Every verification iterates the
manifest and fails if the gateway's response lacks an id or contains one outside it. "Every relevant breaker instance and
target" therefore means exactly these 2 breakers (one per upstream id, ADR-0008) and 4 targets.

### 4a. Prometheus counter scoping (inspected, not assumed)
The metric definitions in `packages/observability/src/metrics.ts` and their labels:

| Metric | Labels | Scopable to a set? | Use in a session |
|---|---|---|---|
| `pulsegate_requests_total` | route, status_class, code | **yes** (route) | requests, status mix |
| `pulsegate_request_duration_seconds` | route | **yes** | latency histogram of the session's routes |
| `pulsegate_retries_total` | route | **yes** | retries |
| `pulsegate_rate_limit_decisions_total` | route, decision, mode | **yes** | allowed / rejected, mode |
| `pulsegate_rate_limiter_unavailable_total` | route | yes (always 0 in v1: no Redis) | not shown |
| `pulsegate_cache_requests_total` | route, result | **yes** | MISS / HIT / COALESCED / bypass |
| `pulsegate_cache_stores_total`, `..._coalesce_fallbacks_total` | route, result / reason | **yes** | stores, fallbacks |
| `pulsegate_upstream_requests_total`, `..._upstream_duration_seconds` | upstream, outcome / upstream | **yes** (upstream) | attempts per upstream |
| `pulsegate_circuit_breaker_transitions_total`, `..._state` | upstream, from, to / upstream, state | **yes** | transition counts, state |
| `pulsegate_upstream_target_requests_total`, `..._ejections_total`, `..._state`, `..._checks_total` | upstream, target, ... | **yes** (upstream + target) | per-replica attempts, ejections |
| `pulsegate_active_requests` | none | **no** (gateway-wide gauge) | **never shown as session data** |
| `pulsegate_cache_evictions_total` | reason | **no** | never shown |
| `pulsegate_cache_entries`, `pulsegate_cache_bytes` | none | **no** (gateway-wide) | never shown as session data |
| `pulsegate_rate_limit_lease_events_total` | event | **no** (and v1 has no Redis) | never shown |
| Node default process metrics | none | **no** | never shown |
| Any series with `route="unmatched"` or `upstream="unknown"` | the shared fallback label | **no** (all unknown ids collapse into it) | never shown |

**Why a baseline delta is sufficient here, and when it would not be.** Each scoped series carries a label value that exists
only inside one set (the generated route/upstream/target id); `GatewayMetrics` maps only *configured* ids to themselves
(`#route`, `#upstream`, `#targetLabels`) and everything else to the shared fallback. Two sessions therefore increment
**different time series** (different label values) even when they run concurrently; a Prometheus counter for one set cannot
be touched by a request routed to another set. The per-session value is `current(series) - baseline(series)`, where the
baseline is read **after** cleanup is verified and **immediately before** the lease is granted (so scrub traffic is not
counted). A delta approach would be wrong exactly when two live sessions could share a series; the lease invariant (at
most one live lease per set) and the manifest filter forbid that. Therefore:
- the BFF accepts a metric sample into a session view only if **every** id-bearing label (`route`, `upstream`, `target`) is
  in that session's manifest; samples with no id label, with a foreign id, or with the fallback label are dropped;
- a series that cannot be scoped is not displayed as session data (table above), and the UI does not offer it;
- gateway restart resets every counter, so all leases end at restart (baselines never span a restart; the BFF detects a
  decrease in a counter and ends the session with "demo restarted").
Cardinality: 240 lane routes multiply labelled series (histogram buckets included); the scrape size is **measured at
Phase 2 step 2** and the sizing (N x G) may be reduced if it is too large.

### 4b. Cleanup state machine (every set, every release)
States of a set: `ready`, `leased`, `releasing`, `scrubbing`, `cooling`, `verifying`, `retired` (terminal until replenishment).
```
ready --lease--> leased --release/expiry/reset--> releasing --in-flight=0--> scrubbing
scrubbing --all conditions met--> cooling --310 s with no request--> verifying --2 stable reads clean--> ready
scrubbing | cooling | verifying --failed OR inconclusive--> retired
```
**releasing:** the BFF stops sending scenario traffic for the set and waits (<= 5 s) until its own in-flight count is 0. Timeout
-> `retired`.

**scrubbing** works per upstream in the manifest (`orders`, `flaky`). The BFF first **reads** `upstreams?ids=<manifest>` and
decides by breaker state; **it never sends a scrub request blindly**:

| Observed breaker | Action | Next |
|---|---|---|
| `closed`, `consecutiveFailures = 0` | none | check targets |
| `closed`, `consecutiveFailures > 0` | send one scrub request (clean path, expected 200); `consecutiveFailures` only resets on a success | re-read |
| `open` | **send nothing.** Wait until `openDurationMs + 1 s` have passed since the BFF first observed `open` (the admin API does not expose the open deadline, and the state stays `open` until a request arrives; the transition to half-open happens lazily inside `tryAcquire`), then one scrub request. That request is the half-open probe | re-read |
| `half-open`, `halfOpenInFlight > 0` | send nothing; wait (<= 5 s) for the probe to settle | re-read |
| `half-open`, `halfOpenInFlight = 0` | send scrub requests, at most `halfOpenSuccessThreshold` (sandbox config: 1) | re-read |

After a scrub request the BFF requires the **response** to be a 200 from a mock replica (`service` echo): a `CIRCUIT_OPEN` or
5xx answer, a timeout or any unexpected shape counts as a failed attempt (the state is re-read; a failure inside half-open
re-opens the breaker, so the next attempt waits again). **Targets, one by one (a 200 for the logical upstream proves nothing about a particular replica).** The manifest has 4
targets (`orders` t0, t1, t2; `flaky` t0). **Rule, applied to every target at every cleanup (no inference from history):**
a target is *recovered* only when **all** of these hold, each evaluated for that target alone:
1. admin state `healthy`, `inFlight = 0`, `consecutiveFailures = 0` (state `ejected` or `probing` is never accepted);
2. **target-attributed success evidence after its last non-healthy observation:** (a) a 200 response whose mock echo
   `service` equals that replica's name, **and** (b) `pulsegate_upstream_target_requests_total{upstream,target,outcome="success"}`
   for that exact target increased by at least 1 during the cleanup (counter delta from the cleanup's own baseline). Both
   must agree; either alone is insufficient;
3. the replica itself answers the mock's `GET /healthz` directly from the BFF (an independent liveness check, before and
   after).
How the BFF reaches a specific target: lane upstreams use round-robin without health checks, so scrub requests to the logical
upstream rotate through usable targets; an `ejected` target becomes `probing` only after `ejectionMs` and then receives exactly
one probe from the rotation. The BFF therefore sends scrub requests (at most `3 x targets` per upstream per round) and tracks
which targets have produced attributed evidence, waiting `ejectionMs + 1 s` between rounds while any target is still
`ejected`. If a probe fails, the target is ejected again for a full period (one round consumed). A target that cannot show
evidence within the **retry budget** retires the set. Single-target upstreams (`flaky`) cannot be ejected (never-last-target
rule) but still require rules 1-3 whenever their breaker was not closed. **Retry budget:** at most 3 rounds per cleanup, each
separated by at least `max(openDurationMs, ejectionMs) + 1 s`; exceeding it -> `retired`.

**cooling clock: the exact start event.** `T_clock` is the BFF-monotonic time of the **latest** of:
- (a) the **settlement** of the last request the BFF sent to any route of the set: response body fully received, or abort,
  or timeout, whichever ends the request (a streaming response counts at its last byte; scenario and scrub requests both
  count; admin reads and mock `/_stats` reads do **not**, because they do not touch the set's stats window);
- (b) the **quiescence proof**: the first of two consecutive reads, 1 s apart, in which the BFF's own in-flight count for the
  set is 0 **and** every target of the set reports `inFlight = 0` (gateway-side evidence: it also catches an attempt that
  the BFF abandoned but the gateway is still serving).
The clock **restarts** at (a) whenever any further request is sent to the set, including scrub rounds. It ends at
`T_clock + 310 s` (300 s window + one 10 s bucket). **Background activity:** the lane config is generated with health checks
**off** (the admin response must say `activeHealthCheck: false`, verified at every read, or the set is retired), passive
ejection re-admission and the breaker's open -> half-open move are lazy (they happen only inside a request, ADR-0051,
circuit-breaker `tryAcquire`), the cache sweep removes entries without recording stats, and the limiter refills by time. No
timer inside the gateway records activity for a lane set, so (a) and (b) are the complete list; the verifier would
see any exception as a non-empty window. **The explicit zero-in-flight check is preserved** twice: (b) above at the start of
cooling and again as predicate item 3 at verification and at lease time.

**verifying** (after `T_clock + 310 s`) reads the set twice, >= 2 s apart; **both** must satisfy the whole clean predicate, and the two reads must agree
(a difference means something changed -> inconclusive):
1. stats window empty for all manifest routes and upstreams (every counter and latency sample zero);
2. both breakers `closed`, `consecutiveFailures = 0`, `halfOpenInFlight = 0`;
3. all 4 targets `healthy`, `inFlight = 0`;
4. the manifest equals the ids in the responses (no missing, no extra);
5. mock `/_stats` for the set's paths unchanged over the last 30 s;
6. the set's lease token is unclaimed.
**Lease grant** re-evaluates 1-4 **again, independently** (a fresh read at lease time, not the cached result of `verifying`),
then takes the baselines, then claims the lease token. Anything failed, **missing, timed out, or unparseable is
"inconclusive" and treated exactly like a failure: the set goes to `retired`, never to `ready`.** The BFF never leases a set
it could not verify.

### 4c. Session lifecycle
1. `POST /api/session`: choose a `ready` set (lanes in rotation), re-verify, baseline, claim token, set an HttpOnly,
   SameSite=Strict, Secure cookie with a random 128-bit session id; lifetime 15 min, idle timeout 5 min.
2. Reset/expiry: `leased -> releasing` as above; the visitor gets another `ready` set immediately if one exists, otherwise the
   capacity response (section 5).
3. The UI states: "Reset gives you a fresh, isolated set. If every set is busy you will see a capacity message."

### 4d. Pool sizing: measurement matrix, budgets and go/no-go (the 12 x 4 pool is provisional until this is complete)
**What is measured.** The generator produces a sandbox gateway config with `M` sets for `M` in **{1, 12, 24, 48}** (48 = 12
x 4; 24 = 12 x 2; 12 = 12 x 1; 1 = one set as the control). Each configuration is measured **3 times** (fresh gateway start
each time) in two conditions, **idle** (startup + 5 min, no traffic) and **loaded** (a fixed reference workload: 100 rps
spread across `min(M, 12)` sets running the scenario mix, 5 minutes after a 60 s warm-up), on the same machine and
container limits as the benchmark suite (Apple M5, Docker Desktop, gateway 2 CPUs / 512 MiB), recording hardware,
versions, config hash and workload as the benchmark rules require. Numbers come only from raw files through a report
script; nothing is hand-copied.

| Column | Measure and source |
|---|---|
| Configured sets / routes / upstreams / targets | counted from the generated config |
| **Series count** | number of sample lines in the ops `/metrics` response, total and per family (route-scoped, upstream-scoped, target-scoped, unscoped) |
| **Scrape size** | bytes of the full `/metrics` body, raw and gzip |
| **Scrape time** | HTTP time for 30 scrapes per condition: p50, p95, max, cold (first) and warm |
| **Heap** | gateway `heapUsed + arrayBuffers` and RSS (from `/metrics` default metrics and `docker stats`), at idle, and 5 min under load; compared with the stats formula `(R + 2) x 64.7 KiB + U x 60.9 KiB` |
| **CPU** | gateway container CPU avg and max (`docker stats` ~1 Hz), idle and loaded, with and without one scrape every 5 s and one filtered poll every 2 s |
| **Event-loop stall** | max `pulsegate_nodejs_eventloop_lag_max_seconds` across the window and during scrapes (so a scrape's cost to other sessions is visible) |
| **Admin response sizes and times** | unfiltered `stats` and `upstreams` (bytes, time); `stats?routes=<5 ids>` and `upstreams?ids=<2 ids>` filtered (bytes, time). Unfiltered is measured first; the filtered columns are measured on the Milestone 0 filter implementation |
| Process startup time | time from start to `/ready` (feeds restore time, section 5b) |

**Resource budgets (fixed before measuring, so they cannot be fitted to the results).** Proposed values, to be confirmed
in ADR-0056:
- scrape size <= 8 MiB raw (<= 1 MiB gzip); scrape time p95 <= 250 ms idle and <= 500 ms loaded; max event-loop stall
  during a scrape <= 50 ms;
- heap growth from the M = 1 control to the tested M <= 64 MiB; gateway RSS <= 256 MiB (the container limit is 512 MiB, so
  2x headroom); CPU average idle <= 5 % and loaded <= 60 % of the 2-CPU limit with the polling above;
- filtered `stats` response for one session <= 64 KiB, filtered `upstreams` <= 16 KiB, filtered poll time p95 <= 50 ms;
  the BFF never polls the unfiltered endpoints (a unit test asserts it).
**Go/no-go rule.** Choose the **largest `M` in {48, 24, 12}** for which **every** budget is met with a **20 % margin** in
**all three repeats of the loaded condition** (a budget with a margin means the observed value is <= 80 % of the budget).
- **GO:** the pool is `M` sets (48 -> 12 x 4; 24 -> 12 x 2; 12 -> 12 x 1). The published concurrent-session limit is still
  set later by the capacity run and is lower than the number of `ready` sets because of cooling.
- **NO-GO at M = 12:** the leased-set design does not fit on one sandbox gateway. Stop and bring the numbers back; the
  options (fewer routes per set, fewer histogram series for lane routes, two sandbox gateways, container per session) are
  a re-plan, not a silent fallback.
- The matrix is re-run on the chosen Linux host before launch; the macOS result decides only the design, not the launch
  size.

## 5. Pool exhaustion, retirement and recovery
**Invariant: there is no fallback to shared state.** If no set is `ready`, the BFF does not reuse a cooling or retired set,
does not route a visitor to a shared route, does not serve cached results as live data, and does not let a visitor in without
a lease. The playground simply says it is full.

| Topic | Behaviour |
|---|---|
| **Capacity response** | `POST /api/session` returns `503` with `{ "code": "DEMO_AT_CAPACITY", "retryAfterSeconds": s }` and a `Retry-After` header: `s` = seconds until the earliest set can become `ready` (min over `cooling` sets of `readyAt - now`, clamped to 5-300 s), or 300 when none is expected. No queue is promised. Existing sessions are unaffected. |
| **Cleanup retry policy** | at most 3 scrub rounds per cleanup, spaced >= `openDurationMs + 1 s`; each failed or inconclusive read counts as a failed round; the whole cleanup has a hard deadline of 120 s (scrub) + 310 s (cooling) + 10 s (verifying). |
| **Retirement policy** | a set is `retired` when: cleanup retries are exhausted; any verification is inconclusive; the manifest does not match; in-flight does not reach 0; a counter decreases (restart/corruption). A retired set is never leased again until replenishment. The reason is recorded (counter label, no visitor data). |
| **Generation replenishment** | static config cannot mint ids, so replenishment means **restarting the sandbox gateway**, which resets every in-memory state and counter and makes all `N x G` sets pristine. Triggers: (a) scheduled nightly, (b) on demand when `ready` sets stay below 25 % of the pool for 10 minutes, (c) after a pool-wide failure. Procedure: stop leasing (state `draining`), let current sessions end (max 20 minutes) or end them with the message "demo restarting", restart the gateway and mocks, re-verify every set from scratch, resume. Changing `N` or `G` is a redeploy. |
| **Pool health reporting** | public `GET /api/pool` -> `{ "state": "ok|degraded|exhausted|draining|unavailable" }` only (no counts, no ids). Internal BFF metrics (not public): sets by state, cleanups started/failed, retirements by reason, lease refusals (`DEMO_AT_CAPACITY`), time from release to `ready`, mock health. Alerts: retired >= 25 %, `exhausted` for > 10 min, any cleanup failing twice in a row. States: `ok` >= 25 % ready; `degraded` 1 to < 25 % or any retirement in the last hour; `exhausted` 0 ready; `draining` restart in progress; `unavailable` mocks or gateway unhealthy. |
| **An upstream that repeatedly prevents cleanup** | if scrub requests fail because a mock replica is down or erroring, the set is retired after the retry budget. A **pool-level guard** stops further leases (state `unavailable`) when 3 sets are retired for upstream-related reasons within 10 minutes or the mock health check fails; the BFF restarts the mocks once (Compose restart) and re-verifies; if it still fails, the pool stays `unavailable` and the on-call alert fires. It never relaxes verification to "let people in". |

### 5b. Pool operations: shutdown, draining, restart, unavailable reporting, restoring capacity
Pool states (public `GET /api/pool` returns only the state and a coarse `reason`): `ok`, `degraded`, `exhausted`,
`draining`, `restarting`, `unavailable`. `reason` is one of `maintenance`, `restart`, `upstream-failure`, `capacity`; never
internal detail.

| Event | Behaviour |
|---|---|
| **Planned restart (nightly, deploy, replenishment)** | 1. state `draining` (reason `maintenance`): `POST /api/session` returns `503 DEMO_RESTARTING` with `Retry-After`; no new leases. 2. Existing sessions continue until their own end or the **drain deadline** (20 minutes; a deploy may use 60 s). 3. At the deadline, remaining sessions receive an SSE `demo-restarting` event, their runs stop, their sets go to `releasing` (cleanup is moot after a gateway restart but is attempted if the gateway stays up). 4. The BFF stops accepting scenario runs, then SIGTERM to the sandbox gateway (existing graceful shutdown: readiness flips, in-flight drain within `shutdownTimeoutMs`, ADR-0030) and the mocks. 5. State `restarting`; gateway and mocks start; the BFF waits for `/ready`. 6. Verify every set from scratch (pristine sets pass in one pass of two stable reads). 7. State `ok`. |
| **BFF process stops (SIGTERM)** | the BFF stops accepting new sessions, flushes nothing to disk (session state is memory-only by design), sends `demo-restarting` to open streams, exits. Sessions are lost by design. Compose stops the BFF before the gateway. |
| **BFF restarts (deploy or crash) without a gateway restart** | all `leased` and `cooling` information is lost, so **every set is `unknown`**: each is read once; a set whose window is empty, breakers closed, targets healthy and manifest correct and whose predicate holds on two stable reads is `ready` (the empty window is direct proof that nothing touched the set for 300 s); any other set goes through `releasing` -> `scrubbing` -> cooling from the BFF's start time. No leases are granted before the first read pass of every set completes. |
| **Gateway crash or restart without a BFF restart** | the BFF detects a decreasing counter or an unreachable admin API: all leases end (`demo-restarting` event), baselines are discarded, pool `unavailable` (reason `restart`); on `/ready` every set is verified from scratch as after a planned restart. |
| **Unavailable reporting** | `GET /api/pool` -> `unavailable|restarting|draining`, session creation -> `503` with `{code: DEMO_UNAVAILABLE|DEMO_RESTARTING, retryAfterSeconds}`; the marketing site and docs are unaffected; an internal metric and alert fire when `unavailable` lasts more than 5 minutes. |
| **Capacity restoration** | after a gateway restart every set is pristine, so restoration is verification time only (the cooling clock is not needed: the empty window is the proof). Target (acceptance criteria, measured in test O3): >= 50 % of the pool `ready` within 60 s of gateway `/ready`, 100 % within 120 s, with verification parallelism of 8. Without a gateway restart, sets that were recently used become `ready` as their cooling ends (<= 310 s after their last request plus verification). A set that fails verification stays `retired` until the next gateway restart (replenishment). |

Operations tests (required before launch; not part of the nine isolation gates, which stay mandatory first): **O1** planned
drain ends sessions at the deadline with the event and rejects new sessions meanwhile; **O2** BFF restart without gateway
restart leases no set before every set has been read, and never leases a dirty one; **O3** gateway restart restores 50 % / 100 %
of the pool within 60 s / 120 s; **O4** `unavailable` and `restarting` states are reported with the right status codes and
never leak counts.

## 6. Request flow and the "What just happened?" panel
The browser sends `{ scenario, params }` only; the BFF validates a closed catalogue and builds the request. The browser
supplies no URL, path, header, method or body.

**Persistent panel (shown for every request).** It answers seven questions, each with its evidence source:

| Question | Answer shown | Evidence |
|---|---|---|
| Which route matched? | route id, method, path pattern | gateway request record |
| Did authentication succeed? | required? yes/no, result, client id | gateway request record |
| Was it rate limited? | allowed/rejected, remaining, mode (local / degraded), `Retry-After` | record + `X-RateLimit-*` headers |
| Was the cache checked? | MISS / HIT / COALESCED / bypass and why | record + `X-Cache` header |
| Did the gateway call the upstream? | yes/no, which upstream and which target | record; mock `/_stats` delta as an independent cross-check |
| Were retries performed? | attempt list: target, outcome, duration | record; mock call delta |
| What did the client receive? | status, error code, request id, total duration | response + record |

**Evidence source (decision R2).** Today the gateway exposes this only partially (response headers and one structured log
line). The panel needs a **bounded, read-only request record**: `GET /admin/api/requests/<requestId>` backed by an in-memory
ring buffer (default off, e.g. 1,000 entries, on in the sandbox), built from the same `outcome` object that already feeds
the log line. Records contain ids and decisions only: no keys, headers, bodies, query strings or client addresses.
Without it, the panel falls back to what headers and the mock counters prove and marks the unanswerable rows "not
reported by the gateway" rather than inferring them.

Scenarios:
1. **Routing:** `GET /l{k}g{g}/route/item`; panel as above plus the replica that answered (mock echo `service`).
2. **Cache:** two sequential GETs on one key; MISS then HIT, both durations, mock `/_stats` delta (1 upstream call for 2
   requests), per-route cache counters from the stats window (not the gateway-wide cache gauge).
3. **Rate limit:** `N <= 30` requests, concurrency 5; allowed/429 counts, headers.
4. **Retry (runs on the single-target `flaky` upstream, because the mock counts `_failTimes` per replica; its breaker threshold is 5 so a 3-failure exhaustion run does not open it):** `_failTimes=2&_key=<session-set key>`: attempts shown from the record (3) and mock delta; plus an
   always-failing variant showing exhaustion.
5. **Breaker:** failing series on the `flaky` upstream (max 8) until `CIRCUIT_OPEN`, rejected requests with `Retry-After`,
   then recovery after `openDurationMs` with the countdown derived from the admin `upstreams` response.
6. **Observability:** the live view (section 7).

## 7. Live metrics flow
One server-side poller (not per visitor) every 2 s while any live view is open: admin `stats?routes=`, `upstreams?ids=`
for the **leased sets only**; ops `/metrics` filtered by label with baselines; mock `/_stats` deltas. The BFF pushes SSE
messages carrying `generatedAt`; the UI marks data **stale** after 3 missed intervals and shows its age; states for
loading, error, empty (first bucket arrives within about 10 s: the UI says so) and "session expired". Percentile
confidence labels (`low`/`approximate`/`adequate`) are kept so a few requests never display a precise p99. Breaker
transitions are shown as counters (no event log exists).

## 8. Gateway changes required (all read-only, additive)
1. `GET /admin/api/stats?routes=a,b` and `/upstreams?ids=a,b`: ids validated against configured ids, at most 16 per call;
   same response shapes.
2. `GET /admin/api/requests/:id` (R2) and its ring buffer, off by default (`admin.requestRecords.maxEntries`, 0 = off),
   **only if the feasibility prototype passes (section 8a).**
3. Nothing that mutates: no reset, no write.
Each gets a contract in `admin-contract`, an ADR, tests and mutations (a record containing a header or query value).

### 8a. Request-record feasibility (inspected; a prototype decides before any invasive change)
**The existing lifecycle (read, not changed).** `handle` in `apps/gateway/src/app.ts` creates a `RequestOutcome` object as its
first statement and stores it in a `WeakMap` keyed by the Fastify request; the same object feeds the `request completed` log
line in the `onResponse` hook and `recordCompletion`, which runs **exactly once** (`metricsRecorded`) from `onResponse` or from
the response `close` event (so aborts are covered, which `onResponse` alone would miss). Fields today: `routeId`, `clientId`,
`authFailure`, `errorCode`, `attempts` (a count), `rateLimitMode` (only `degraded`), `cacheStatus` (hit | miss | bypass |
coalesced), `coalescedWith`, `cacheStore`, `span`, `clientRequestId`.

**Coverage of the seven panel questions and the required cases:**
| Case | In `outcome` today | Gap |
|---|---|---|
| Normal 200 | route, client, cache status, attempts count | final status and duration are on the reply, not on `outcome`; upstream id derivable from the route |
| Cache hit | `cacheStatus = hit`, `attempts` unset | none (no upstream call is the correct reading) |
| Early rejections (404, 405, 400 target, 401, 429) | the same object is created before parsing, so `errorCode` and `authFailure` are set in the `catch`; `routeId` set once matched | rate-limit decision (`allowed`, `remaining`) is a local variable at the call site; **rejected requests have `errorCode` only** |
| Retries | `attempts` count only | **no per-attempt target, outcome or duration**: `onAttemptSettled` is a constructor callback shared by all requests and carries `routeId` but not the request |
| Timeouts | `errorCode = UPSTREAM_TIMEOUT` (final) | per-attempt timeouts that were retried are invisible |
| Breaker decisions | `errorCode = CIRCUIT_OPEN` | the breaker state and whether the request was a half-open probe are not recorded |
| Client abort | `errorCode = CLIENT_ABORTED` via `close` | covered, provided the record is written where `recordCompletion` runs, not in `onResponse` |
| Requests that never reach `handle` (parser errors, `upgrade`, `CONNECT`) | none | by design: no request id, metrics only; they are excluded from records and documented |
**Conclusion before prototyping:** about half of each record exists; the missing parts are a rate-limit decision snapshot, a
**bounded per-request attempt list** (needs a per-request callback from `ProxyService`, additive) and the breaker/probe
flag. This is feasible, but it touches `app.ts` and `proxy-service.ts`, the two largest files, so it is gated by a prototype.

**Prototype (Milestone 0, on a branch, to be discarded or merged as ADR-0057 decides).** A preallocated ring of `maxEntries`
slots, a record written at the single exactly-once completion point, attempt details held in a small fixed-size array on
the outcome (at most `maxAttempts` entries), off by default behind one boolean check. It measures: (1) **allocation**:
heap profile and `--trace-gc` over 1 M `fastify.inject` requests with the buffer off and on (bytes allocated and retained per
request); (2) **latency overhead**: the K1 scenario at 500 rps, 3 repeats, off vs on, reporting delta p50/p99 and CPU; (3)
**off-mode cost**: a micro-benchmark proving the disabled path is indistinguishable from baseline; (4) **coverage tests**
for every row above plus a seeded-secret test (no header, query, address or key value ever appears in any record).
**Go/no-go:** see the Milestone 0 checklist in the roadmap (budgets: on-mode delta p50 <= 0.05 ms and p99 <= 0.20 ms, <= 1 KiB
retained per record, ring <= 1 MiB at 1,000 entries, off-mode within noise, change confined to the new module plus <= 3
existing files). **NO-GO fallback (already designed):** the "What just happened?" panel runs on response headers, per-set
counters and mock counters and marks unanswerable rows "not reported by the gateway".

## 9. Security boundaries
1. Internet reaches only Caddy -> static site, SPA, BFF.
2. BFF -> sandbox public port; BFF -> admin/ops/mock internal. Visitors never learn those addresses.
3. No internet egress from the sandbox; upstreams are the fixed mocks: no open proxy, no SSRF.
4. The admin token (>= 32 chars) and demo keys exist only in the BFF's environment; never returned, never logged; gateway
   response headers pass an allowlist.
5. The sandbox runs the real gateway code and limits (size limits, header stripping stay on).
6. A BFF or sandbox outage degrades to "demo unavailable"; the static site never depends on it.

## 10. Data handling, quotas, availability and capacity

**Four separate data categories** (each documented; none is a substitute for another; this is a design statement, not legal
advice, and a privacy review is required before launch):

| Category | Where | Fields | Purpose | Retention | Deletion |
|---|---|---|---|---|---|
| **1. Gateway request records** (proposed feature R2) | in-memory ring buffer inside the gateway process only; never written to disk, logs or metrics | request id, route id, method, auth result and client id, rate-limit decision and mode, cache status, upstream and target ids, attempt list (target, outcome, ms), final status, error code, timings. **Never:** path, query string, headers, bodies, client address, API key, user agent | the "What just happened?" panel; operator explain tool | **default off** in production; on in the sandbox. Bounded: at most 1,000 records **and** at most 15 minutes old | overwritten first-in-first-out, expired by age, lost at restart; no export |
| **2. Playground session counters** | BFF process memory only | random session id, set id, lease and last-activity times, per-scenario run counts, request counts for quotas, metric baselines. No IP address, no free text | quotas, isolation, live view | until the session ends, and at most 20 minutes; nothing survives a BFF restart | removed at expiry/reset; sweeper every 60 s |
| **2b. Per-IP quota counters** | BFF memory | keyed by an HMAC of the client IP using a **random salt held only in memory and rotated every 24 h**; counts only | session-per-hour limit | the quota window (1 hour); the salt is dropped at rotation so the key cannot be recomputed | memory only; gone at restart |
| **3. Infrastructure and security logs** | the sandbox host: reverse-proxy access log and BFF/gateway application logs (Docker `json-file`, size-capped rotation) | proxy access log: timestamp, method, path **without query**, status, duration, response size, **no client IP, no user agent, no cookies, no headers**. Application logs: timestamp, level, event name, ids of sets and sessions, error codes; no request content. Abuse events (quota or kill-switch blocks): timestamp, reason, the salted IP hash (as 2b, so not linkable across days) | operating and defending the service, debugging | **7 days** (rotation), shortened to 72 h if no incident needs them; extended only for an active incident, then deleted | automatic rotation and deletion; manual purge on request is possible only for entries still within retention |
| **4. Analytics** | none | none | none | none | there are no analytics, no third-party scripts, no tracking cookies. Adding any requires its own ADR and a consent design. The HTML check fails the build if a third-party script tag appears |

**Resolution of the earlier proposal.** The "7 days with truncated IP" proposal is **withdrawn**. Truncated IPs are still
personal data in many regimes and are unnecessary: the proxy access log does not record the address at all, and quota
enforcement uses an in-memory, rotating-salt hash. The 7-day figure now applies only to category 3, which contains no IP.
It is not "the retention of request records": category 1 is memory-only, age-capped at 15 minutes and unrelated to log
retention. **Third parties:** the hosting provider and network may log connection data outside our control; they are named
on the privacy page once the host is chosen (decision R3/R5). The session cookie is strictly necessary (HttpOnly, no
tracking); it needs no consent banner under the usual reading, to be confirmed in the review.

**Quotas (proposed):** per session 60 gateway requests/min, 3 in flight, scenario length caps (breaker <= 30 s); per IP (hash)
5 sessions/hour; global 150 requests/s to the sandbox; at most `N` concurrent sessions by pool size; kill switch by env var.
**Availability:** best effort, no SLA, nightly restart, may be unavailable. **Capacity:** **unmeasured**; the published
concurrent-session limit comes only from the measured capacity run, until then the page says "limited capacity".
**Representativeness:** shared-process mock-upstream sandbox; results illustrate behaviour, not production performance.
Optional bot gate (Turnstile) is deferred pending a privacy review.

## 11. Isolation gates (the playground UI must not start until all nine pass)

**Scope of the gate.** G1-G9 are written first, against an **isolation core** (set manifests, the cleanup state machine,
the clean predicate, metric filtering, pool state) in a library with its own harness, running against the real gateway and
mocks. The **BFF service** (HTTP API, sessions endpoints, SSE, quotas, scenarios) and the **UI** start only after G1-G9 pass
against that core. (This is the reading of "no BFF implementation before G1-G9" that lets the gates be testable at all;
confirm it.)
Each gate is an automated test in `apps/playground-api` (unit with a fake clock where possible, plus a Docker integration
run against the real gateway and mocks). IDs are used in CI names and mutation entries.

| # | Test | Specification (pass criteria) |
|---|---|---|
| G1 | **50-cycle reuse** | Repeat 50 times on the same set: lease -> run all five scenarios with varied parameters -> release -> cleanup -> (real clock in the nightly job, injected clock in the unit harness) -> lease. Every new lease: all manifest counters (stats and delta-adjusted Prometheus) equal 0, breakers closed with `consecutiveFailures 0`, 4 targets healthy, first cache request is a MISS and counts one upstream call, limiter allows its full burst of 10. Includes cycles that end with the breaker `open`, `half-open` and `closed` with failures, and with an ejected replica. |
| G2 | **Concurrent sessions** | 12 sessions in parallel, each running all scenarios with different request counts. Each session's displayed counters equal exactly its own request counts (known by the test). The sum over sessions equals the gateway's totals for the lane routes. No session's data contains another set's id. |
| G3 | **Dirty-set refusal** | For each of: `consecutiveFailures = 2`, breaker `open`, breaker `half-open` with a probe in flight, an `ejected` target, a `probing` target, a non-empty stats window, a missing manifest id, an extra id, an unreachable admin API, a timed-out read, two reads that disagree, a stale lease token: the BFF refuses to lease the set, and the set is `retired` or stays out of `ready`. Never `ready`. |
| G4 | **Filter correctness** | Admin `stats?routes=` and `upstreams?ids=` return only the requested ids and reject ids outside the manifest and lists longer than 16; the BFF drops metric samples with foreign, missing or fallback labels. |
| G5 | **No secrets** | Seed distinctive values for the admin token, demo keys and their digests; assert none appears in any BFF response, SSE message, log line or error body; admin and ops addresses never appear. |
| G6 | **Closed catalogue** | Fuzz the BFF API (paths, methods, params, header injection, oversize bodies); the sandbox gateway receives only requests built from the catalogue; anything else is rejected before the gateway. |
| G7 | **Prometheus counter isolation** | Two sessions on two sets generate **concurrent** traffic of different sizes (for example 7 and 19 requests, mixed outcomes, including `CIRCUIT_OPEN`, 429, HIT and retries). Scrape `/metrics` through the BFF's filter; assert that **session A's displayed deltas equal exactly A's own counts and B's equal B's**, for every scoped family in section 4a; neither includes the other's increments; unscoped families (`active_requests`, cache entries/bytes, evictions, process metrics) and `route="unmatched"` are absent from both views. A third check generates traffic on A's set **after** B's baseline and proves B's delta is unchanged. |
| G8 | **Breaker cleanup** | Drive a set into each state and run cleanup, with a recording of every request the BFF sends: from `open` no request is sent before `openDurationMs + 1 s`; from `half-open` with a probe in flight none is sent until it settles; from closed-with-failures exactly one scrub; every scrub gets a 200 from a mock replica; after cleanup both breakers closed with `consecutiveFailures 0`, all 4 targets healthy and each replica echoed once if it had been ejected. Failure cases: mock down, scrub returns 5xx twice, the breaker re-opens mid-cleanup, a read times out -> the set is `retired`, never `ready`. The recorded request log also proves no blind scrub. |
| G9 | **Pool exhaustion** | Lease every set; the next `POST /api/session` returns `503 DEMO_AT_CAPACITY` with a `Retry-After` within 5-300 s and does not create a session or touch any set. With all sets `cooling`, `retired` or mixed, still `503`; at no point does any visitor receive a route outside a freshly verified, exclusively leased set. Retire sets until `exhausted`, then replenish (restart) and prove recovery to `ok`. `GET /api/pool` reports the right state in each case and never leaks counts or ids. Repeated upstream failure triggers the pool guard (`unavailable`) and stops leasing. |
Mutations (each must turn a gate red): lease without the clean predicate; one verification read instead of two; scrub sent
while `open`; baseline taken before cleanup; foreign label accepted; unscoped family displayed; a retired set returned to
`ready`; capacity response falling back to a shared set; session id reused across leases; lease token not enforced.

## 12. Deployment and cost
One small VM running Compose (caddy, playground-api, sandbox gateway, mocks); site on static hosting. Provider, region and
price are **not estimated** here; choose after the capacity measurement. Sandbox gateway metrics and BFF counters
(sessions, busy responses, scenario runs, refused leases) feed a basic dashboard and an alert on "set retired".

## 13. Risks
Verification relies on the stats window being the observable that proves emptiness (it is, per id); sets retired by
verification failure reduce capacity (alerting); static config means new scenarios need a redeploy; the id pool inflates
`/metrics` size (measure the scrape); shared-process latency noise (disclosed).
