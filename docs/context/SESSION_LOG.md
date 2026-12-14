# Session Log

Append-only. Newest entry at the **bottom**. One entry per working session, written by `/handoff`.
Format: date · goal · what changed · decisions (ADR links) · open threads.

---

## 2026-10-23 · Project read-through + agentic setup
- **Goal:** understand the three spec documents and set up Claude Code context sharing.
- **Changed:** added CLAUDE.md, docs/context/{STATE,SESSION_LOG,OPEN_QUESTIONS}.md, docs/adr/ (template + ADR 0001–0012),
  .claude/settings.json with hooks (SessionStart context injection, secret guard, edit tracking, Stop handoff reminder),
  slash commands /adr /handoff /spec-check, and a `spec-reviewer` subagent.
- **Decisions:** seeded ADRs from the specs; no new design decisions taken.
- **Open threads:** 14 open questions logged (config schema shape is the first blocker). Repo got its own `git init` on `main`; initial commit contains specs + Claude setup.

## 2026-10-23 · Decide Q1: route → upstream binding
- **Goal:** settle how routes reference upstream services.
- **Changed:** git repo initialized in `backend/` with the first commit (088f5e2). Added ADR-0013; updated ADR index,
  OPEN_QUESTIONS (Q1 resolved, notes added to Q4 and Q7), CLAUDE.md security invariant, STATE next steps.
- **Decisions:** [ADR-0013](../adr/0013-routes-reference-upstream-id.md): mandatory `upstreamId`, URLs only in top-level
  `upstreams[]`, http/https only, unique ids, unknown ids fail startup, shared upstream = shared breaker.
- **Open threads:** Q2, Q4, Q5, Q7 still block the config schema; route matching must handle same prefix + different methods.

## 2026-10-23 · Decide Q2, Q4, Q5, Q7: rest of the config schema
- **Goal:** unblock Phase 1 by settling the remaining config-schema questions (all recommended options chosen).
- **Changed:** ADR-0013 committed (71f3b2a). Added ADRs 0014–0017; updated ADR index, OPEN_QUESTIONS (four moved to Resolved,
  Q10 narrowed), CLAUDE.md invariants (405, maxAttempts meaning), STATE next steps.
- **Decisions:** [0014](../adr/0014-auth-config-shape.md) nested `auth: { required }`;
  [0015](../adr/0015-breaker-config-location.md) global `circuitBreaker` defaults + per-upstream override;
  [0016](../adr/0016-retry-config-semantics.md) `maxAttempts` = total attempts, optional backoff fields;
  [0017](../adr/0017-route-matching-and-forwarding.md) segment-aware longest-prefix + method, 405 + `Allow`, preserve prefix, verbatim query.
- **Open threads:** Phase 1 unblocked; next is the monorepo scaffold. Q3, Q6, Q8–Q14 remain for later phases.

## 2026-10-23 · Q10 error codes, admin auth, URL joining
- **Goal:** finish Q10 and lock down base-path joining + query handling before Phase 1 (user request).
- **Changed:** ADRs 0014–0017 committed (46f7823). Added ADRs 0018–0020; updated ADR index, OPEN_QUESTIONS
  (Q10 resolved, new Q15 and Q16), CLAUDE.md error/security invariants, STATE next steps.
- **Decisions:** [0018](../adr/0018-client-error-codes.md) 400 `BAD_REQUEST` / 413 `PAYLOAD_TOO_LARGE` are gateway-decided
  client errors, never upstream failures; [0019](../adr/0019-upstream-url-joining.md) raw `basePath + path`, dot segments → 400,
  `baseUrl` path-only, query byte-for-byte; [0020](../adr/0020-admin-authentication.md) admin on a separate port (default 9090)
  with `ADMIN_TOKEN` bearer, disabled when unset, 401 `ADMIN_AUTHENTICATION_FAILED`.
- **Open threads:** Q16 (header forwarding, incl. stripping `X-API-Key`) now blocks the proxy; Q15 (health/metrics port) is needed
  before wiring listeners. Request-size limit key/default to be chosen with the config schema.

## 2026-10-23 · Q15/Q16: header forwarding, operations listener
- **Goal:** record the user's final decisions on header forwarding and health/metrics ports, plus the oversized-response error.
- **Changed:** ADRs 0018–0020 committed (f3fea23). Amended ADR-0018; added ADRs 0021–0022; updated ADR index,
  OPEN_QUESTIONS (Q15, Q16 resolved; Q8 narrowed; new Q17), CLAUDE.md invariants (headers, listeners, 502 code), STATE.
- **Decisions:** [0018](../adr/0018-client-error-codes.md) amended: 502 `UPSTREAM_RESPONSE_TOO_LARGE` (abort if mid-stream; cache limit = bypass only);
  [0021](../adr/0021-header-forwarding.md) strip hop-by-hop + `X-API-Key`, `Authorization` opt-in via `forwarding.authorization`,
  `X-Forwarded-*` rebuilt from `server.trustedProxies`; [0022](../adr/0022-operations-listener.md) ops listener 9091 on 127.0.0.1, always on.
- **Open threads:** Phase 1 fully unblocked. Config names `forwarding.{authorization,forwardedHost}` were chosen by Claude. Q17 (request-ID handling) is new.

## 2026-10-23 · Q12 breaker failures, no WebSockets
- **Goal:** record the user's Q12 resolution, the no-WebSocket scope and the acceptance tests from their review.
- **Changed:** ADRs 0021–0022 committed (f9257c7). Added ADRs 0023–0024; amended 0015, 0016, 0018, 0021 (cross-refs and
  acceptance tests); updated ADR index, OPEN_QUESTIONS (Q12 resolved), CLAUDE.md invariants, STATE.
- **Decisions:** [0023](../adr/0023-no-websockets-v1.md) upgrades/h2c/CONNECT get an explicit 400 via Node `upgrade`/`connect`
  handlers, never 101; [0024](../adr/0024-breaker-failure-classification.md) consecutive failures per attempt, breaker checked
  before every retry, `failureStatuses` default [500,502,503,504], `UPSTREAM_RESPONSE_TOO_LARGE` counts once and isn't retried,
  client aborts don't count, size limit enforced while streaming.
- **Open threads:** Claude-chosen details to confirm: `failureStatuses` default, CONNECT handling, upstream 101 → 502,
  last error returned when breaker opens mid-retry. Remaining open: Q3, Q6, Q8, Q9, Q11, Q13, Q14, Q17.

## 2026-10-23 · Phase 1: monorepo scaffold
- **Goal:** set up the pnpm monorepo (TS strict, Vitest, ESLint, Prettier) and the real commands in CLAUDE.md.
- **Changed:** ADRs 0023–0024 committed (4cb55ec). Added root package.json, pnpm-workspace.yaml, tsconfig.base/json,
  eslint.config.js, vitest.config.ts, Prettier/EditorConfig files, pnpm-lock.yaml; `packages/shared` (error registry from
  ADR-0018 + `GatewayError`, 5 tests). Prettier reformatted .claude/settings.json (whitespace only). CLAUDE.md Commands filled in.
- **Decisions:** [ADR-0025](../adr/0025-monorepo-tooling.md): TS 6.0.3 (not 7, since typescript-eslint supports only <6.1), ESM,
  `.ts` imports + `erasableSyntaxOnly` + `rewriteRelativeImportExtensions`, `@pulsegate/source` export condition, single root configs.
- **Verified:** `pnpm check` passes (format, lint, typecheck, 5 tests); `pnpm build` emits dist with `.js` imports;
  Node 26 runs package source directly. Cross-package source resolution not exercised yet (no consumer package).
- **Open threads:** next is `packages/config` (Zod schema for ADRs 0013–0024; pick request/response size-limit keys).

## 2026-10-23 · Phase 1: packages/config
- **Goal:** Zod schema + loader implementing ADRs 0013–0024, with actionable errors and tests.
- **Changed:** scaffold committed (22bc791). Added `packages/config` (schema.ts, errors.ts, loader.ts, 2 test files; deps zod 4.6.7,
  yaml 2.9.1) and `config/routes.example.yaml`; ADR-0026; ADR index, CLAUDE.md, STATE updated.
- **Decisions:** [ADR-0026](../adr/0026-config-schema-defaults.md), **chosen by Claude, pending user review**: size-limit keys under
  `server.limits` (1 MiB / 10 MiB), admin bind 127.0.0.1, `auth.required` default true, `rateLimit` required per route,
  `maxAttempts` default 1, bounds, method list, pathPrefix charset, strict unknown keys with legacy-key hints, frozen output.
- **Verified:** `pnpm check` (56 tests) and `pnpm build` pass; a sample bad file yields 6 readable issues without echoing the URL password.
- **Open threads:** cross-field errors only show once per-field errors are fixed (Zod limitation, documented). API-client/key config
  is not designed yet (Phase 2). Next: `apps/gateway` (first consumer of the `@pulsegate/source` condition).

## 2026-10-23 · Commit workflow change
- **Changed:** user committed `packages/config` as 991a3a6 and pushed to origin (github.com/divyanshi-sachan/PulseGate).
  Added "Git workflow" to CLAUDE.md; STATE repo note updated.
- **Decisions:** from now on Claude gives commit commands and waits for the user to commit; Claude doesn't commit or push.

## 2026-10-23 · Phase 1: apps/gateway proxy
- **Goal:** Fastify server, RouteRegistry, UpstreamRegistry and ProxyService.
- **Changed:** user committed the workflow docs. Added `apps/gateway` (routing/, proxy/, app.ts, main.ts; fastify 5.12.7, undici 8.12.3),
  unit tests in src/ and integration tests + harness in test/; vitest/tsconfig now include `*/test/`. ADRs 0027, 0028; ADR-0019 note;
  Q17 resolved; CLAUDE.md, STATE updated.
- **Decisions:** [0027](../adr/0027-request-ids.md) (user: always generate request IDs); [0028](../adr/0028-gateway-implementation-notes.md)
  (Claude, pending review): backslash → 400, Expect stripped, deadline covers body streaming, PULSEGATE_CONFIG/LOG_LEVEL, one log line per request.
- **Verified:** `pnpm check` (113 tests, stable over 3 runs), `pnpm build`; smoke run of `main.ts` with the example config: health/ready OK,
  502 for an unreachable upstream, 404 normalized, clean SIGTERM, API key absent from logs. Cross-package `@pulsegate/source` resolution works.
- **Bug fixed:** destroying an oversized undici body without an error listener crashed the process (found by tests).
- **Open threads:** `/metrics` and the admin listener not built yet; the mid-stream oversized test accepts either a reset or a truncated body.

## 2026-10-23 · Phase 1 complete: mock upstreams + Docker Compose
- **Goal:** finish Phase 1 with mock upstream services and a Docker Compose dev environment.
- **Changed:** user committed apps/gateway. Added `examples/mock-upstreams` (fault injection via `_` query params, 8 tests), multi-stage
  `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `pnpm dev:up/dev:down`, README quickstart; ADR-0029; ADR-0022 amended; CLAUDE.md, STATE.
- **Decisions:** [ADR-0029](../adr/0029-dev-environment.md) (Claude, pending review): node:26.4.0-slim, pnpm via npm (no corepack in Node 25+),
  `pnpm deploy --legacy` bundles, non-root runtime, Compose mounts the example config unchanged, ops listener stays on 127.0.0.1.
- **Verified:** `pnpm check` (121 tests); `docker compose up --wait` → all healthy; curl through the gateway: 200 forwarding with
  key/auth stripped and XFF rebuilt, 404/405/400, 503 pass-through, 504 timeout, 502 reset, 502 oversized, mid-stream cut-off, 400 upgrade;
  9091 unreachable from host; no secrets or query strings in logs; clean SIGTERM. Stack torn down afterwards.
- **Open threads:** Phase 2 needs an API-client/key config design first. Images ~400 MB (slim later). Q3, Q6, Q8, Q9, Q11, Q13, Q14 open.

## 2026-10-23 · ADR-0029 review follow-ups: shutdown, readiness, verification
- **Goal:** address the user's four verification points before accepting ADR-0029.
- **Changed:** `server.shutdownTimeoutMs` (schema, example, defaults test); `Gateway.close()` now bounded + idempotent, returns `{ forced }`;
  `UpstreamRegistry.destroy()`; lifecycle tests; stricter chunked oversize test + in-limit chunked test; log-capture harness + tests.
  ADR-0030; ADR-0029 → Accepted; ADR-0026/0028 updated; CLAUDE.md hazards.
- **Verified:** (1) Node 26.4.0 + pnpm 11.9.0 + frozen lockfile in the build stage; (2) mocks healthy before the gateway starts, `/ready` scope
  documented (upstreams excluded on purpose); (3) Content-Length and chunked oversize paths tested; (4) Docker SIGTERM drain (200, ~2 s)
  and forced close at the 2 s deadline (exit 0). `pnpm check`: 129 tests.
- **Bug fixed:** every successful response logged a false "aborted mid-stream" warning (pipeline passes `undefined`, not `null`).
- **Unexplained:** one Docker run was SIGKILLed after 1.2 s; not reproducible with an explicit `-t 10` or under Compose. Recorded in ADR-0030.

## 2026-10-23 · Phase 2: API-key auth + local rate limiting
- **Goal:** design (with the user) and build API-client config, auth and the local token-bucket limiter.
- **Decisions (user, all recommended options):** [ADR-0031](../adr/0031-api-clients-and-keys.md): separate clients file with SHA-256
  digests, `pg_` keys via `pnpm keygen`, multiple keys + expiry, rotate/revoke by restart, any client on any auth route, identical
  401s; [ADR-0032](../adr/0032-local-rate-limiting.md): per route + client (or client IP), X-RateLimit-* + Retry-After, lossless
  sweep then LRU at 100k buckets, no failed-auth throttling yet. Q8, Q9 resolved.
- **Changed:** `packages/config` clients schema/loader + `rateLimit.maxBuckets`; new `packages/rate-limiter`; gateway auth module,
  keygen, pipeline wiring, sweeper; harness routes default to `auth.required: false`; example config (payments public), clients
  example with a public demo key, Compose mounts it, Dockerfile copies the new manifest; README, CLAUDE.md, ADR-0026.
- **Verified:** `pnpm check` (170 tests); mutation checks (shared bucket, no-429) fail the new tests; Docker: 200/401/401, per-IP public
  route, exactly 20/22 POSTs allowed with Retry-After 2, no key or digest in logs, failure reasons logged.

## 2026-10-23 · Phase 2 review checks
- **Goal:** add the user's four checks: key rotation/revocation/expiry, trusted-proxy spoofing, eviction under pressure, header consistency.
- **Changed:** `LocalLimiterStats.maxBuckets`; `GatewayOptions.sweepIntervalMs` (test hook); eviction log reports the limiter's own cap;
  new `apps/gateway/test/phase2-hardening.test.ts`; per-key revocation unit tests; limiter pressure tests; ADR-0031/0032 updated
  with an explicit header table.
- **Decisions:** rate-limit headers appear exactly when a bucket was consulted, so not on 401/400/404/405 (documented in ADR-0032).
- **Verified:** `pnpm check` (183 tests); three mutations (trust any XFF, no cap, headers on success only) each fail the suite.

## 2026-10-23 · Phase 3: retries + circuit breakers
- **Decisions (user, all recommended):** Q11 `halfOpenSuccessThreshold` (default 1); Q3 lowercase states; retries only for
  GET/HEAD/OPTIONS without a body; optional `attemptTimeoutMs`. Claude-chosen (in [ADR-0033](../adr/0033-retries-and-breakers.md), to review):
  Retry-After on CIRCUIT_OPEN, hold retryable responses until the next permit, settle breaker outcome at body end.
- **Changed:** new `packages/reliability`; ProxyService rewritten as an attempt loop; config adds the two settings with cross-field
  validation; app wires the breaker registry (transition logs), `attempts` in request logs, Retry-After on 503, `clientErrorHandler`
  normalized 400s; Dockerfile copies the new manifest; example config, README, CLAUDE.md, ADR-0026/0032/0033.
- **Verified:** 223 tests, stable over 3 runs; 4 mutations caught (one only after adding a fail-fast latency test); Docker demo of
  retries at a 30% fail rate, breaker isolation and half-open recovery. My first Docker script expected the orders breaker to stay closed
  after I had already caused 5 consecutive failures; the gateway was right and the script was wrong.

## 2026-10-23 · Phase 3 review: retained responses and socket hygiene
- **Goal:** make the retained-503 vs CIRCUIT_OPEN contract explicit, and prove retained bodies don't leak sockets.
- **Changed:** harness `connectionsAccepted()` / `openConnections()`; 6 tests (3 contract, 3 socket); explicit discard of a held body
  when the client leaves during backoff; ADR-0033 updated.
- **Finding (corrected):** I suspected a leak on client-abort-during-backoff. Experiments showed none: undici applies the attempt's
  abort signal (which includes the client signal) to the body. The explicit discard stays as defense in depth; the streaming-503
  test fails only when both mechanisms are removed. My first leak test used a fully received 4-byte body, where an idle pooled
  keep-alive socket looked like a leak. I fixed the test to use a still-streaming body.

## 2026-10-23 · Phase 4: Redis-backed distributed rate limiting
- **Decisions (user, all recommended):** `REDIS_URL` env + tuning in config; fail-open = degraded local fallback with
  `X-RateLimit-Mode: degraded`; fail-closed = 503 `RATE_LIMITER_UNAVAILABLE` + not ready; Testcontainers with skip/`REQUIRE_REDIS_TESTS`.
  See [ADR-0034](../adr/0034-redis-rate-limiting.md); Claude-chosen details are marked there.
- **Changed:** rate-limiter adds Lua script, `RedisTokenBucketLimiter`, `ResilientRateLimiter`; new error code; config `rateLimit.redis`;
  gateway Redis client, readiness ping, startup wait, shutdown quit, degraded header; new `packages/testing` (Redis container, TcpProxy);
  `allowBuilds` denies three install scripts; distributed config + Compose override; Dockerfile manifests; docs.
- **Verified:** real-Redis suites (script, atomicity, two instances, both policies via cut/stall proxy, boot without Redis); mutation checks
  (non-atomic JS, no fallback, readiness) all caught; Docker: exactly 30/100 across two instances, outage → 503 + not ready, recovery.
- **Mistakes caught:** start() didn't wait for Redis (6/60 503s); tests initially shared one bucket key; skip warning swallowed by Vitest;
  a zsh variable-as-command slip made one Docker run do nothing (re-run correctly).
- **Spec restored (user request):** `technical_implementation.md` reset to its original content from 088f5e2. Commit 6a3d0c9
  had accidentally added 26 blank lines and a pasted `git add -A`, and an uncommitted edit had turned the closing principle into a
  blockquote. The diff against 088f5e2 is now empty.

## 2026-10-23 · ADR-0034 review amendments + CI
- **Decisions (user):** approved ADR-0034 with amendments: keep the TTL margin (lower bound tested), redact Redis credentials everywhere,
  **fail startup** without Redis, single-flight readiness ping, `/health` independent; fail-open `/ready` = 200 with a degraded body
  (user choice). Phase 5 scope decided in [ADR-0035](../adr/0035-phase5-scope.md) (Q6, Q13 resolved).
- **Changed:** `apps/gateway/src/redis/{redis-url,single-flight}.ts` + tests; `GatewayStartupError`; readiness bodies; main exits 1 on
  startup failure; harness `captureLogs(level)`; Redis tests updated (boot failure, wrong password, probe burst, degraded body);
  `scripts/mutation-check.ts` (16 mutations, baseline-checked), `scripts/smoke-distributed.sh`, `.github/workflows/ci.yml`; CLAUDE.md rule.
- **Found:** a malformed `REDIS_URL` would have leaked the password through Node's URL TypeError `input` property; fixed and tested.
- **Verified:** 253 tests with Redis required; all 16 mutations killed (37 s); smoke 30/70 across two instances. CI not yet run on GitHub.

## 2026-10-24 · Phase 5: response cache + Prometheus metrics
- **Decisions:** ADR-0035 (user); implementation rules in [ADR-0036](../adr/0036-response-cache-and-metrics.md) (Claude-chosen, to review):
  GET + 200 only, no Set-Cookie/private/no-store/no-cache, Vary only on configured headers, TTL min(route, s-maxage/max-age),
  global 10k entries / 64 MiB LRU, X-Cache + Age, metric families and bounded labels.
- **Changed:** new `packages/cache`, `packages/observability` (prom-client 15.1.3); config `cache.scope`, `cache.varyHeaders`,
  `responseCache`; ProxyService body tee + attempt-settled hook; gateway cache lookup/store, metrics hooks, `/metrics`;
  5 new mutation entries; Dockerfile manifests; example config, README, CLAUDE.md, ADR-0026.
- **Verified:** 294 tests (Redis required), 21/21 mutations, Docker cache + metrics, GitHub CI green on 55428b1 (check 111 s, docker 42 s).
- **Fixed along the way:** a sloppy first draft of the breaker+cache test (placeholder upstream) rewritten before running; `too_large`
  reported eagerly so it reaches the log; label test now excludes Node runtime metrics (GC `kind` label).

## 2026-10-24 · ADR-0036 review
- **Review (user):** approved with 8 clarifications. Mapped each one to code and tests in ADR-0036 *Review*.
- **Gaps found and fixed (point 4):** `Expires` and upstream `Age` were ignored, malformed `max-age` fell back to the route TTL,
  response `Pragma: no-cache` was ignored, and freshness counted from body end. Now TTL = min(route, lifetime) − Age from receipt.
- **Added:** unit tests (directive edge cases, Vary *, key composition, exact byte accounting, concurrent bounds), integration tests
  (Age/Expires end to end, 100 concurrent distinct requests vs bounds, broken stream and client abort never stored + upstream released,
  swept gauges), metrics tests (hits vs attempts, public /metrics 404, full breaker cycle, mixed-run consistency); 4 mutations.
- **My test mistakes:** an Age-only freshness bug in my own new code (caught by its test); a metrics test whose flaky upstream shared
  a call counter with other requests (gateway was right, test fixed).
- **Verified:** 312 tests (Redis required), 25/25 mutations.
- **Dashboard decided (user, all recommended):** [ADR-0037](../adr/0037-dashboard.md). Build starts after this commit.

## 2026-10-24 · Dashboard planning
- **Goal:** plan the dashboard before building (user request).
- **Findings:** no admin listener or `ADMIN_TOKEN` handling existed; the TS/ESLint setup is Node-only; no account design system exists.
  **API gap:** a single 5-minute aggregate can't drive honest trend charts, and client-side history built from polls would be smeared and
  empty after reload. The fix is to expose the window's buckets in the API.
- **Measured:** chart-library cost over React 19 (Vite 8 prod builds): Recharts 3.10.1 +106.1 KB gz, uPlot 1.6.32 +21.3 KB gz.
- **Decisions (user):** UI files without a token; Compose dashboard override on 127.0.0.1:9090; Recharts (lazy + CI budget); Playwright
  e2e now; 30 × 10 s buckets; in-repo design tokens. User product bar: polished, no fabricated data, data logic outside presentation.
- **Changed:** `docs/plans/dashboard.md` (approved), ADR-0037 amendments, STATE next steps. No code yet.

## 2026-10-24 · Dashboard plan: second review
- **Review (user):** proceed after fixing five items + two smaller ones. All incorporated into `docs/plans/dashboard.md` and ADR-0037.
- **Corrections to my plan:** the p99 rule ("< 10 samples") was statistically wrong, since a 256-sample reservoir has ~2.6 tail samples
  for p99; replaced with per-percentile tail-count rules (≥ 5 beyond the estimate) and a 512-sample Float32 reservoir. My memory figure
  counted only raw samples; replaced with a typed-array layout, a formula ((R + 2) × 64.6 KiB + U × 60.9 KiB) and a required heap benchmark.
- **Added:** a rate formula table (bypass excluded from hit ratio, limiter-only denominator, per-attempt failure rate, null on 0), the Docker
  boundary (token is the real control; cross-container 401 check), CI bundle-budget script, deterministic Playwright stack, full contracts
  for all five endpoints with a screen-to-field check.

## 2026-10-24 · Dashboard step 1: contracts + StatsWindow
- **Changed:** new `packages/admin-contract` (Zod schemas for all five endpoints, shared constants); `stats-math.ts` (nearest rank, weighted
  quantile, Kish ESS, per-percentile confidence, every rate formula) and `stats-window.ts` (typed-array 30 × 10 s buckets, 512-sample
  reservoirs, route/unmatched/total/upstream series) in `packages/observability`; `scripts/bench-stats-window.ts` + `pnpm bench:stats`
  (CI); 10 mutations; Dockerfile manifest; CLAUDE.md; [ADR-0038](../adr/0038-stats-window-implementation.md).
- **Verified:** 30 unit tests, 10/10 new mutations, benchmark within formula +12 % with no growth over 1M requests.
- **Mistake caught:** the first benchmark version undercounted memory by ~20 % (lazy ArrayBuffer release across configs in one process);
  fixed by isolating each config in a child process. Not yet wired into the gateway (step 2).

## 2026-10-24 · ADR-0038 review: quantiles, confidence, overflow, clocks
- **Changed:** confidence replaced by an accuracy-derived rule (95 % that the estimate lies within ±5 / ±2 / ±0.5 percentile points →
  n ≥ 385 / 457 / 1,522), verified by Monte Carlo; buckets now follow a monotonic clock anchored at startup and clamped to never
  run backwards; counters saturate at 2³² − 1; new weighted-quantile tests (fractional weights, ties, exact boundaries); 3 new
  mutations, ESS mutation re-pointed; ADR-0038 *Review*; plan §2.1.
- **Found:** the old "≥ 5 tail samples" rule fails the p99 accuracy target (< 90 % coverage at n = 500); the old wall-clock bucketing
  could reset a newer slot after a backward clock step.
- **Note:** a per-bucket p99 can now never be "ok" (≤ 512 samples), an honest consequence documented for the dashboard.

## 2026-10-24 · ADR-0038 second review: honest confidence labels
- **Changed:** thresholds now exact from the order-statistic Beta distribution (383 / 484 / 1,707, the n from which coverage
  stays ≥ 95 %), replacing the normal approximation; labels `none` / `low` / `approximate` / `adequate` (`adequate` = one
  bucket under the i.i.d. model; `approximate` = window, empirical only); window effective samples = min(Kish, Woodruff);
  API gains `effectiveSamples`; incomplete beta + coverage helpers tested against SciPy; 5 mutations new or re-pointed
  (41 total); ADR-0038 *Second review*; plan §2.1.
- **Found:** the old p99 threshold 1,522 has only 94.05 % exact coverage, p95 = 457 dips below 95 % before 484, and Kish
  alone labels slow-burst windows whose true coverage is 82–85 %.

## 2026-10-24 · Dashboard step 2: admin listener and API
- **Changed:** admin listener on `config.admin` only with `ADMIN_TOKEN` (≥ 32 chars, SHA-256 + timingSafeEqual); one auth
  hook for every request; five `/admin/api/*` endpoints from the shared contracts; StatsWindow fed from every metrics call
  site (allocated only with the admin listener); attempt callback carries the route id; 24 socket tests; 6 mutations
  (47 total); ADR-0039.
- **Found:** `retryRate` can exceed 1 (retries per upstream-reaching request), so the schema's [0, 1] bound was wrong;
  the abort path never counted retries in Prometheus.
- **Next:** step 3, static UI serving and security headers.

## 2026-10-24 · Dashboard step 3: static UI serving
- **Changed:** `/admin/ui/*` served from `PULSEGATE_ADMIN_UI_DIR` without a token (exemption tied to the matched route's
  `config.public`, not the URL); fail-closed path rules (ADR-0019 checks, decoded-segment checks, real-path containment,
  extension allow-list); index fallback only for extensionless paths; immutable hashed assets; strict CSP and security
  headers; startup fails on a UI dir without index.html; 32 socket tests incl. 20 attack paths; 6 mutations (53 total);
  ADR-0040.
- **Note:** the CSP forbids inline styles; step 5 must confirm Recharts works under it (Playwright).
- **Next:** step 4, `apps/dashboard` scaffold.

## 2026-10-24 · Dashboard step 4: scaffold, client, token gate, budget
- **Changed:** `apps/dashboard` (Vite 8.3.5, React 19.3.1) wired into typecheck, lint (react-hooks) and Vitest projects;
  design tokens with tested WCAG AA contrast; contract-validating API client with typed errors; sessionStorage token
  store; token gate that verifies before keeping; shell with lazy Overview KPIs; `scripts/check-bundle.ts` (+ CI step);
  `MIN_ADMIN_TOKEN_LENGTH` moved into the contract; 55 new tests; 6 mutations (59 total); ADR-0041.
- **Measured:** initial 93.6 KB gz / 120, total 94.8 KB / 260; Zod + contract ≈ 27 KB of the initial load. The built UI
  ran under the gateway's strict CSP in a real browser with no console errors.
- **Next:** step 5, charts (Recharts, lazy) + chart-data + screens + polling/staleness; re-measure the bundle.

## 2026-10-24 · Dashboard step 5: charts, screens, polling
- **Changed:** Recharts 3.10.1 (lazy chunk); `chart-data` (gaps, partial/low-confidence notes, denominators); reusable
  `TimeSeriesChart` (figure + hidden table, CSS-class colours with dash patterns, isolated-point dots); SVG sparklines;
  `usePoll` (5 s, no overlap, interval-bounded, pause/resume/refresh, stale after 2 misses, 401 → gate); `ScreenFrame`
  states; five screens; History-API navigation with real URLs; 44 new tests (88 dashboard); 8 mutations (67 total);
  ADR-0042. Removed the unused `use-resource.ts` (exposed by a surviving mutation).
- **Measured:** initial 94.6 KB / 120, total 203.9 KB / 260 gz; Recharts kept (uPlot fallback not needed). Real-browser
  run with plan §7's traffic: 40 % rejections, 80 % hits, faulty breaker Open; no CSP violations.
- **Next:** step 6, Docker/Compose dashboard, Playwright e2e, CI jobs, Docker verification, docs.

## 2026-10-24 · Dashboard step 6: Docker, Playwright, CI (Phase 5 complete)
- **Changed:** the gateway image ships the dashboard (`/app/ui`, root-owned, maps stripped; +0.21 MB); `pnpm dev:dashboard`
  (127.0.0.1:9090, local-only token); e2e Compose override + `config/routes.e2e.yaml`; `scripts/e2e.sh` (fresh stack,
  cross-container 401/200 check, UI CSP check, Playwright, always torn down); Playwright 1.64.1 suite (4 tests, exact
  numbers, no CSP violations); CI `e2e` job with artifacts; e2e tsconfig; loader tests for both configs; README dashboard
  section; 1 mutation (68 total); ADR-0043.
- **Found:** Zod 4's `new Function` probe triggers a CSP `script-src` violation in the browser; fixed with jitless mode in a
  first-imported module (guard test + mutation), CSP unchanged.
- **Unverified:** the CI `e2e` job runs on the next push.
- **Next:** Phase 6, release and benchmarks.

## 2026-10-24 · Phase 6 planning started
- **Checked:** CI on `1110e32`: `docker` and the new `e2e` job green on GitHub; `check` was still on its mutation step.
- **Drafted:** `docs/plans/phase6.md` (benchmarks B0–B6, release deliverables, order of work), not yet reviewed.
- **User direction:** no license for now; **test on real data first**. What "real data" means (real upstream APIs,
  realistic load, or the user's own service) is not settled yet. Ask before building.
- **Blockers resolved:** Q3/Q6/Q8/Q9/Q11 are all answered (ADRs 0032, 0033, 0035); STATE's blocker line is updated.
- **Later the same day:** the user chose real public APIs (correctness) + k6 against mocks (load). Inventory and plan in
  `docs/plans/real-data-testing.md` (R1–R9, F1–F6, K0–K8, CI split). Probe: Postman Echo and httpbin reachable;
  JSONPlaceholder resets TLS from this network (excluded). Awaiting plan review.

## 2026-10-24 · Real-data testing, step 1: deterministic faults in Docker
- **Plan:** approved with review tightening (§3a: equivalent K0/K1 baselines, K4 cache-key stability and three-way
  reconciliation, K5 interval derived from the limiter's semantics, informational performance thresholds).
- **Changed:** mock `_failTimes`/`_key` (bounded, tested); e2e routes `e2e-slow`, `e2e-retry` and `e2e-recover` with their
  own upstreams; Playwright F1–F6 (timeout, retry then success, retries exhausted, breaker open, recovery, isolation)
  with exact totals including polls; e2e.sh checks the recovery transitions in `/metrics`; 1 mutation (69 total);
  ADR-0044.
- **Ran:** `pnpm test:e2e` twice (4/4 passed, transitions found, stack removed); `pnpm check` (524 passed); mutations 69/69.
- **Next:** step 2, real public API smoke tests (Postman Echo + httpbin, ≤ 30 requests per run, opt-in).

## 2026-10-24 · Real-data testing, step 2: real public API smoke tests
- **Changed:** opt-in `pnpm test:real` (`vitest.real.config.ts`, `tests/real/public-apis.real.ts`, `config/routes.real.yaml`)
  with checks R1–R9 + R2b, a ≤ 30-request budget enforced in code, 250 ms pacing, skip-with-reason for unavailable
  providers, `REAL_API_ONLY`; workflow `real-apis.yml` (manual dispatch only); ADR-0045.
- **Ran:** 10/10 passed twice (16 provider requests each); with `REAL_API_ONLY=httpbin`: 4 passed, 6 skipped with reason;
  with `REAL_API_ONLY=` (empty): 10/10. `vitest list` confirms the default suite has no `tests/real` file.
- **Found:** both providers' edges strip `X-Request-ID`/`X-Forwarded-For` even on direct requests; R2 rewritten,
  R2b adds a control-backed `X-API-Key` check. A workflow bug (empty input excluding both providers) was fixed before
  shipping.
- **Next:** step 3, the k6 suite against the mocks.

## 2026-10-24 · Real-data testing, step 3: k6 suite against the mocks
- **Changed:** k6 2.3.0 pinned by digest; `docker-compose.bench.yml`/`bench-redis.yml` (fixed limits, k6 on the Compose
  network); pinned bench configs + loader tests; scenarios K0–K9; `scripts/bench.sh` (snapshots, `docker stats`
  sampling, raw gzipped k6 output); `bench-keys.ts`, `bench-meta.ts`; `bench-report.ts` (reconciliation gates, derived
  K5/K8 intervals, refuses missing values; 16 tests); mock `GET /_stats`; `k6-inspect.sh` in CI; `bench.yml`
  (manual dispatch); 3 mutations (72 total); ADR-0046.
- **Ran:** quick profile twice, all 13 scenarios: 84/84 gates each; k6 inspect 18/18; `pnpm check` 543 passed;
  mutations 72/72.
- **Found:** achieved-rate undercount for variable-length scenarios (fixed); quick-profile tail latencies unstable (by
  design not published).
- **Next:** step 4, a full-profile run on this Mac with the committed report.

## 2026-10-24 · Real-data testing, step 4: first full benchmark run
- **Ran:** full profile, all scenarios (about 20 min), plus 2 full K8 repeats. Reports committed under
  `benchmarks/reports/` (3 runs). First run: 104 gates passed, 2 failed (K8-tput-2: 1 × RATE_LIMITER_UNAVAILABLE).
- **Found:** intermittent fail-closed 503s (1, 0, 0, 0, 12, 0 across 6 windows) correlated with ~94–102 ms event-loop
  stalls, also on an idle instance, which suggests Docker Desktop VM pauses plus the 50 ms Redis command timeout →
  Q15. K7: the breaker opened 3 times under 20 % random failures because retries count per attempt (configuration
  trade-off, documented). K9: no sustained saturation up to ~4,000 rps; one isolated 196 ms stall. Q13: no stampede
  possible in these scenarios, so it needs a dedicated one.
- **Changed:** report generator: precise error counts, stall vs saturation in K9, per-instance CPU and limiter-unavailable
  counts in K8, k6 CPU sampling (3 new tests, 19 in total); ADR-0047; Q15 added and Q13 reopened; README benchmark
  section (numbers copied from the report).

## 2026-10-24 · Q15 measurement, part 1 (Mac) and the CI fix
- **Committed for the user:** step 4 as `e764f87` (one-time request).
- **Changed:** reports gain a per-window "event-loop stalls vs fail-closed 503s" table; `BENCH_K8_REPEAT`;
  `bench.yml` `k8_repeat` input with the `gha-ubuntu` label; the Q15 decision rule is fixed in OPEN_QUESTIONS before
  measuring; the 3 committed reports are regenerated from unchanged raw files.
- **Ran:** Mac, 10 Redis windows: 2 with limiter 503s (5 total), 7 with stalls ≥ 50 ms (max 163.7 ms).
- **Found via gh (now signed in):** CI on `9458b23` failed in `k6-inspect.sh` with a Linux permission error. Reproduced
  with a Docker volume, fixed with `--user` in `k6-inspect.sh` and `bench.sh` (ADR-0046 amendment); verified locally
  with K5 (14/14 gates).
- **Next:** the user pushes; then `gh workflow run bench.yml` with `only=K8, k8_repeat=5, profile=full`, and the Q15
  decision per the rule.

## 2026-10-24 · Q15 resolved: Redis command timeout default 350 ms
- **Committed and pushed for the user:** `eea2b6e`. CI passed (check, docker, e2e; the k6 permission fix works on Linux).
- **Ran:** `bench.yml` on GitHub (`only=K8, k8_repeat=5`, run 40100183226): 0 limiter 503s, stalls ≥ 50 ms in 7/10
  windows (max 84.5 ms, loaded instance only). By the pre-agreed rule → raise to the smallest round value ≥ 2 × 163.7 ms
  = 350 ms. Mac verification at 350 ms: 0 limiter 503s in 10 windows (stalls up to 154 ms); 44/44 gates.
- **Changed:** default in the schema, tests, distributed example, ADR-0026/0034 notes; `bench-meta.ts` records the
  effective limiter settings and reports state them (older runs say "not recorded" rather than assume); ADR-0048; Q15
  moved to Resolved.

## 2026-10-25 · Q13 stampede plan (draft)
- **Planned, not implemented:** `docs/plans/q13-stampede.md`. Scenarios: Q13-A cold-key burst (exact N calls), Q13-B
  expiry herd (500 rps, 300 ms upstream, TTL 2 s), Q13-C fast-upstream control. Gates on reconciliation; a decision
  rule fixed before measuring (≥ 10× amplification per refill plus origin in-flight ≥ 10 or a gateway memory cost
  ≥ 10 % of its limit → implement deduplication with its own ADR). The plan states openly that the design already
  predicts about 150× at those parameters.

## 2026-10-25 · Q13 measured and decided: implement request deduplication
- **Built:** mock `maxInFlight` per path (tested); the `bench-stampede` route (+ loader test); `stampede-burst.js` /
  `stampede-herd.js`; per-response `pg_duration` with the cache result; runner `BENCH_ONLY=Q13`; report gates (k6 MISS =
  `/metrics` = mock calls; burst = N; burst start spread < 300 ms; 0 retries), refill clustering, a decision table, a
  pool-cap note; 5 new tests (25 in total); 2 mutations.
- **Ran:** quick (68/68 gates) and full (68/68). Full: bursts 50 → 50 and 200 → 200 calls (origin peak capped at 128 by
  the upstream pool); herd median 151 per refill (model 151), in-flight 128; control median 2. Memory criterion not met
  (−1.1 MiB). Rule → implement (ADR-0049).
- **Fixed in the report while reading:** burst "achieved rps" used a 60 s window (0.8 rps); it now uses the measured span.
- **Next:** a deduplication design plan for review (options in the plan's §5).

## 2026-10-26 · Request deduplication design plan (draft)
- **Planned, not implemented:** `docs/plans/request-dedup.md`. A single-flight `InflightFills` per cache key (bounded
  waiters and keys), waiters bounded by their own deadline, hand-off on a leader abort or error, individual fallback for
  non-storable or oversized responses, the same keys and partitions (never cross-client). Open decisions D1 (a
  `COALESCED` label vs counting it as a hit), D2 (hand-off vs a detached leader), D3 (default on vs opt-in).
- Q13 commit `d5fceb4` was already pushed by the user (its subject is truncated by one letter; left as is).
- **Decided by the user:** D1 = `COALESCED` label, D2 = hand-off, D3 = on by default with `cache.coalesce: false` to opt out.

## 2026-10-26 · Request deduplication, step 1: ADR, InflightFills, config
- **Changed:** ADR-0050 (the design, D1–D3); `packages/cache` `InflightFills` (leader/waiter/none, idempotent settle that
  removes the key before resolving waiters, waiter and key bounds, waiter signal) with 13 unit tests;
  `responseCache.coalesce.{maxWaitersPerKey, maxPendingKeys}` (1000/10000) and route `cache.coalesce` (default true) in
  the schema, example YAML, ADR-0026 and defaults tests; 3 mutations. A 4th mutation survived and showed an
  unreachable guard (a stale settle removing a newer fill can't happen): guard and mutation removed, test renamed.
- **Not yet:** the gateway doesn't use any of it (step 2).

## 2026-10-27 · Request deduplication, step 2: gateway integration
- **Committed and pushed for the user:** step 1 as `15bc311`.
- **Changed:** `InflightFills.join(key, owner)` exposes the leader to waiters; the gateway's miss path loops
  hit → leader → waiter (hand-off on failure) with settlement in the capture, the error paths and a close safety net;
  `X-Cache: COALESCED`; log `coalescedWith`; metrics `result="coalesced"` + `pulsegate_cache_coalesce_fallbacks_total`
  (ADR-0036 table); `ForwardRequest.startedAtMs` so waiting never extends the route deadline; `Gateway.coalescing.stats()`;
  12 socket tests; 5 mutations (82 in total).
- **Bug caught by the tests:** `AbortSignal.timeout` rejects fractional milliseconds; every request 500'd until the
  deadline arithmetic used `Math.ceil`.
- **Next:** step 3, stats window, admin contract, dashboard.

## 2026-10-31 · Audit and the five-improvements plan (draft)
- **Audited (read-only):** the full repo for a Cisco SDE resume (report delivered in chat): verified claims, weaknesses (no
  load balancing, per-instance state, single event loop, Redis RTT per request, auth before limiter, IPv6 /64, no tracing,
  no TLS), test counts (581 with Docker, 568 without: the 13 Redis tests need Testcontainers) and measured numbers from
  the committed reports.
- **Planned, not implemented:** `docs/plans/portfolio-improvements.md` for the audit's five improvements: (1) upstream
  targets + load balancing + health checks, (2) Toxiproxy fault-recovery suite, (3) Redis token leasing, (4) distributed
  tracing, (5) Linux capacity and soak. Decisions D1–D5 pending (breaker stays per upstream, Linux evidence from CI with 3
  repeats, OpenTelemetry depth, opt-in inbound request IDs, leasing off by default).
- **State at this point:** dedup step 2 is still uncommitted (HEAD 15bc311); Docker is stopped.
- **Decided by the user:** D2 = GitHub runner, 3 repeats; D3 = OpenTelemetry spans; order = plan order, dedup steps 3–4 around item 5.

## 2026-10-31 · Portfolio improvements, item 1 step (a): targets, load balancing config, TargetSet
- **Committed and pushed by the user:** dedup step 2 as `af1a9ea`; Docker started; full suite 581/581 before starting.
- **Changed:** upstream config (`targets`, `loadBalancing`, `outlierEjection`, `healthCheck`, exactly one of
  `baseUrl`/`targets`, aliases of `targets[0]` kept until step b); `TargetSet` in `packages/reliability` (round-robin,
  least-connections, passive ejection, one-probe re-admission, forced pick, retry exclusion); ADR-0051; ADR-0026 rows;
  example YAML; 6 config tests + 20 TargetSet tests; 6 mutations (88 in total); suite 607 passing.
- **Found by a test:** the health-check path pattern accepted `//evil`; empty segments are now rejected.
- **Next:** step (b), proxy integration, per-target pools, metrics and socket tests.

## 2026-10-31 · Item 1 step (b): targets in the proxy
- **Committed by the user:** step (a) as `f602923`.
- **Changed:** `UpstreamRegistry` (pool per target, `TargetSet` per upstream, `connectionsPerTarget`); `ProxyService.#begin` pairs
  each attempt's breaker permit with a target lease (retries exclude the failed target; abort/gateway errors are neutral);
  per-target metrics and state-change logs; config aliases removed; admin shows the first target's URL until step (d);
  11 socket tests; 5 mutations (93 in total).
- **Found by mutations:** two retry-exclusion mutations survived the first tests (round-robin rotates away anyway); added
  least-connections tests where a busy target and a failed one make the exclusion necessary.
- **Next:** step (c), active health checks.

## 2026-10-31 · Items 1c–1e, dedup 3–4, items 2–3 (one long session; the user asked to finish everything before reporting)
- **Item 1:** `HealthChecker` + `TargetSet.reportCheck`, registry probes, `pulsegate_upstream_target_checks_total`; admin
  `upstreams[].targets[]` + dashboard table (time left instead of `ejectedUntil`); `pnpm test:failover` (0 client errors in
  one local run, 4 gates held) and CI job `failover`. Mutations 93 → 100.
- **Dedup:** `cache.coalesced` in stats/contract/dashboard (route series 66,300 B; bench:stats re-measured); Q13 re-run: 1
  upstream call per burst and per refill, bench-report gates now depend on `requestDeduplication` (default true).
- **Item 2:** `pnpm test:faults` (Toxiproxy pinned by digest, T1–T6 pass; negative control confirmed the gates can fail);
  workflow `Faults` (dispatch only).
- **Item 3:** `LeasingLimiter`, `LEASE_SCRIPT`, `rateLimit.lease`, metric, gateway wiring, fault scenario T6; 11 mutations.
  **Not run:** the K8 lease benchmark (tooling and report section exist).
- **Next:** full check/mutation/build/e2e once items 4–5 land; the user commits.

## 2026-10-31 (later) · Items 4–5 via parallel agents, final checks, audit update
- **Item 4 (ADR-0054):** tracing built by an agent without the OTel SDK (zero new dependencies; deviation from D3 recorded), 25 unit + 10 socket tests, 6 mutations. **Item 5 (ADR-0055):** Linux bench tooling only.
- **Checks:** `REQUIRE_REDIS_TESTS=1 pnpm check` 717 passing; build, bundle budget, Docker e2e green; mutation suite 119 (two stale patterns repaired: Lua PEXPIRE duplicate, chart denominator).
- **Docs:** CLAUDE.md commands, STATE, audit update `docs/audit/2026-10-31-cisco-audit-update.md`.
- **Not run:** K8 lease benchmark, tracing overhead, Linux runs, CI jobs `failover`/`Faults` on GitHub. Nothing committed.

## 2026-11-02 · Product discovery and UI plan (documents only)
- Wrote `docs/product/*` (5 files) from the current code: read-only admin API, static config, no accounts/release yet.
  Recommends a Vite+React site on shared design tokens, a leased-slot sandbox for the playground, and OpenAPI → CLI → read-only MCP.
- No ADR yet: every choice is a proposal awaiting the user's five decisions. No source changed; nothing committed.
- Earlier the same day: K8 lease benchmark (20x fewer Redis script calls, one local run) and coverage were added to ADR-0053 and the audit update.

## 2026-11-02 (later) · Product plan revision 2
- Revised the five `docs/product/` files per the review: isolation redesign (disjoint lane/generation id sets, clean predicate incl. breaker scrub, baselines for cumulative counters, admin read filters), request-record proposal (R2) for the "What just happened?" panel, allowlisted read-only endpoints, SEO/HTML acceptance checks, Linux evidence reconciliation, 350 ms wording, Phase 0 license/CONTRIBUTING/CHANGELOG. No code; no ADR until R1-R8 are answered.

## 2026-11-02 (later) · Product plan revision 3
- Added: Prometheus label scoping table from the real metric definitions (unscopable families listed), the full breaker cleanup state machine (open/half-open aware, lazy open->half-open noted, no blind scrubs, every manifest breaker/target verified, inconclusive = retired), four-category data table (request records, session counters, logs, analytics; truncated-IP proposal withdrawn), pool exhaustion/recovery rules, nine isolation gates G1-G9, ADR list 0056-0063, first milestone. Decisions R1-R7 recorded. No code.

## 2026-11-03 · Product plan revision 4 (planning only)
- Added: pool-size measurement matrix (M in 1/12/24/48) with budgets and go/no-go (4d); per-target recovery proof; exact cooling-clock event; request-record feasibility from the real `RequestOutcome` lifecycle plus prototype gates (8a); pool operations (drain, restart, unavailable, restoration, tests O1-O4); ADR proposals 0056-0064; Milestone 0 checklist A-H. No code, no ADRs written.

## 2026-11-03 (later) · Milestone 0 started
- Gate reading confirmed by the user. Item A done (ADR-0060, ADR-0063). Agents running for B, C, E, F; D pending. ADRs 0056-0059, 0061, 0062, 0064 not yet written (written when their step lands).

## 2026-11-03 (later still) · M0 item B done
- Item B (`scripts/gen-sandbox-config.ts`, 32 tests, 2 mutations, `pnpm gen:sandbox`) built by an agent; item C partly in the tree, agents C, E (worktree) and F (worktree) still running; D next. No decision made, so no ADR; STATE unchanged since the last entry.

## 2026-11-03 (M0 item C) · admin read filters done
- Item C: `stats?routes=` / `upstreams?ids=` (ADR-0058, 16 tests, 5 mutations). Measured on a synthetic 240-route/96-upstream config, one run: filtered stats 17.5 KiB vs 691 KB unfiltered, filtered upstreams 4.0 KiB vs 173 KB. Duplicates rejected; `total` stays gateway-wide. Agents D (tooling only; matrix run waits for E to finish), E and F still running. No new decision beyond ADR-0058.

## 2026-11-03 (M0 item F) · prerender spike done
- Item F (worktree `agent-abf2511715ad3f113`, branch `worktree-agent-abf2511715ad3f113`, uncommitted): both `vite-react-ssg@0.9.1` and a custom Vite+`renderToString` script meet every acceptance criterion (h1/meta/canonical/OG/benchmark table with JS off, hydration without warnings under strict CSP, HTML check fails on 12 mutated cases). Custom script recommended for ADR-0062 (no inline scripts, no new dependency, faster); `vite-react-ssg` stays the fallback. ADR-0062 not yet written. Agents D (tooling) and E still running.

## 2026-11-03 (M0 item D tooling) · matrix tooling built; generator fixed
- Item D tooling built and smoke-validated (not a result): `pnpm pool-matrix` (about 2 h 20 min), report script evaluates the budgets automatically (37 tests).
- **Finding fixed:** the mock's `_failTimes` is counted per replica, so retry-then-success was non-deterministic on the 3-replica upstream. The generator now routes the `retry` route to the single-target `flaky` upstream and raises that breaker's `failureThreshold` to 5 (a 3-failure exhaustion run must not open it); plan scenario 4 updated; 32 generator tests and 2 mutations green.
- **Watch item:** the smoke run saw filtered `stats` for 5 routes at about 61 KiB under load against the 64 KiB budget (51.2 KiB with margin), so the stats budget may fail at every M; the matrix decides and budgets are not to be changed after measuring.
- The real matrix waits for agent E (overhead benchmarks) to finish so the two do not disturb each other.

## 2026-11-04 · M0 item E result: NO-GO under the fixed criteria
- Prototype (worktree `agent-ad2eb43ad9e068e1a`, branch `worktree-agent-ad2eb43ad9e068e1a`, uncommitted; based on commit 6745d2e, so merging needs the `app.ts` hunks re-applied on top of later work): ring 749 KiB at 1,000 records, 767 B retained per record, p50 +0.017 ms, CPU -0.3 points, off-mode +2.3 us per request, 3 existing files changed: all pass. **p99 +0.582 ms vs the 0.20 ms criterion: fail.** The three off runs alone span p99 2.48-3.31 ms, wider than the delta, so 3 repeats cannot separate it from noise. Criteria were not tuned. Report: `benchmarks/reports/request-record-prototype-report.md`.
- Per the checklist, NO-GO = discard the prototype and use the headers-and-counters fallback panel; whether to register a re-run with more repeats is the user's decision (a changed protocol). Matrix run (item D) started after E finished.


## 2026-11-04 · M0 item D result: pool matrix NO-GO
- Report `benchmarks/reports/20261104T040955Z-apple-m5-pool-matrix.md` (single local run). Verdict NO-GO: M = 12 fails. Filtered stats (~260 KiB vs 64 KiB) and upstreams (~38 KiB vs 16 KiB) exceed budget at every M including M = 1 (per-route payload, estimate was wrong); event-loop stall fails at M = 1 too (not pool-driven); some repeats had hygiene failures. Scrape size, heap, RSS and CPU pass with wide margin at M = 48. Budgets not changed. ADR-0064 records this. Work stops at this gate; the owner decides the re-plan. M0 status: A, B, C, F GO; D NO-GO; E NO-GO; G confirmed; H pending.

## 2026-12-07 · Autonomous run starts: commit, shrink payload, re-run matrix
- Owner authorised commit and push, chose shrink-and-re-run for the pool NO-GO, the fallback panel for request records, and no deployment.
- Committed and pushed the pending tree; discarded the record prototype (ADR-0057, report kept); added `buckets=` (ADR-0058) and fixed the new lag measure before measuring (ADR-0064); made the 400-socket lease test send in waves.
- Second matrix run started; its verdict is pending. Nothing from Milestone 1 started.

## 2026-12-07 · Pool matrix GO at M = 48
- Second run passes (ADR-0064). Milestone 0 complete; starting Milestone 1 (isolation core, G1-G9), with the Phase 1 site built in parallel in a worktree.

## 2026-12-07 · Milestone 1: isolation core and gates G1-G9
- Added `packages/playground-core` (ADR-0056); 30 gate tests pass against the real gateway and mocks under a fake clock; gate mutations killed; `pnpm check` green with 854 tests. Not yet committed.
- Phase 1 site built by a parallel agent (`472d992` on its worktree branch); merge pending. Not viewed in a browser.

## 2026-12-07 · Playground backend and UI
- `apps/playground-api` and the `/playground/` UI (ADR-0059), with Docker stack `pnpm dev:playground`. Verified with curl and the built-in browser against the real-clock stack. Polling instead of SSE; no drain deadline, pool metrics or capacity run.

## 2026-12-07 · Phase 3/4 merged; final verification running
- Merged read-only admin views, dashboard screens, OpenAPI, CLI and MCP (ADR-0065 to 0067); check green with 897 tests. Full mutation suite, build, budgets and e2e running; commit not yet pushed.
- Final verification: 152/152 mutations, build, bundle budget, OpenAPI, site check and e2e green; System, Keys, Configuration and Guides screens checked in the browser with no console errors. Pushed (`ae34f8b`). System shows version 0.0.0 until a release sets it.

## 2026-12-07 · Landing page, documentation, setup guide, design skill
- Added skill `aesthetic-ui-ux`; rebuilt the landing page; added seven docs pages and `/get-started/` (ADR-0068). Generated setup verified against a real local API in Docker; checked at desktop and phone width. Not deployed.

## 2026-12-08 · First trial in front of a real-shaped app (bookstore API)
- Followed the quickstart clone/build and the setup page. Keys, limits, caching, retries, timeout, breaker and recovery worked; 400 concurrent requests gave only 200/429.
- **Bug (not fixed):** two requests with different `Cookie` headers under one API key share a cache entry (bob got alice's response). Cookie is forwarded upstream but neither bypasses nor partitions the cache.
- Gaps: HEAD and CORS preflight answer 405 with the generated config; `Authorization` not forwarded and the guide has no option; reads stay stale after writes for the TTL; guide's test command hits the bare prefix.

## 2026-12-09 — fixes from the bookstore trial
- Cookie requests now bypass the cache and single-flight (ADR-0069); unit + gateway test + mutation `cache-with-cookie`.
- Setup guide: HEAD on reads, optional unauthenticated OPTIONS route for CORS preflights, optional Authorization
  forwarding, "path to try" field, cache staleness hint; docs Caching text updated. 905 tests, 156 mutations, site check green.

## 2026-12-14 — specialist agent team and audit wave 1 (in progress)
- Added `.claude/agents/{backend-engineer,frontend-designer,qa-tester,security-reviewer,ux-reviewer,docs-writer}.md` and the
  manager playbook `.claude/skills/orchestrate/SKILL.md` (orchestrator-worker, least-privilege tools, disjoint files, gates decide).
- Audit wave 1 (QA, security, UX) done; writers running: frontend (UX fixes), docs (done), backend (ADR-0070 header spoofing,
  CLI http token, playground TRUST_PROXY warning). Next: QA minors (encoded dot segments, setup guide quoting/cache bound, CLI explain/validate).
- Nothing committed yet; gates run when writers finish.

## 2026-12-14 — agent waves 1 and 2 delivered
- Wave 1 (commit 315723a): header drop (ADR-0070), encoded separators (ADR-0071), CLI/playground hardening, UX + docs fixes.
- Wave 2: config input hardening (ADR-0072: host placeholders, YAML errors, 5 MiB cap), MCP JSON-RPC codes. Gates: 939 tests
  with Redis, 166 mutations, site check, e2e (wave 1). Remaining: no-clone install needs owner approval to publish.

## 2026-12-14 — v0.1.0 image published
- Tagged v0.1.0; image on ghcr verified by anonymous pull and health check. Guide/docs switched to `docker pull`. CLI not on npm yet (needs NPM_TOKEN).
