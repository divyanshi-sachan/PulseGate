# Architecture Decision Records

Accepted ADRs **override** the spec documents where they conflict. Create new ones with `/adr <title>`
(copy [0000-template.md](0000-template.md), next number, add a row below).

| ADR | Title | Status |
|---|---|---|
| [0001](0001-modular-monolith.md) | Modular monolith in a pnpm monorepo | Accepted |
| [0002](0002-fastify-undici.md) | Node.js + TypeScript, Fastify server, Undici forwarding | Accepted |
| [0003](0003-zod-static-config.md) | Zod-validated static configuration | Accepted |
| [0004](0004-local-token-bucket.md) | In-memory token bucket as the baseline limiter | Accepted |
| [0005](0005-redis-lua-limiter.md) | Redis Lua script for distributed rate limiting | Accepted |
| [0006](0006-postgres-off-hot-path.md) | PostgreSQL is not on the request path | Accepted |
| [0007](0007-bounded-safe-retries.md) | Retries are bounded and restricted by request semantics | Accepted |
| [0008](0008-per-upstream-breaker.md) | Circuit breakers scoped per upstream, in-memory | Accepted |
| [0009](0009-conservative-cache.md) | Conservative caching defaults with a bounded memory cache | Accepted |
| [0010](0010-pipeline-order.md) | Fixed request pipeline order | Accepted |
| [0011](0011-normalized-errors.md) | Typed, normalized gateway errors | Accepted |
| [0012](0012-defer-shared-state.md) | Defer shared caching and distributed breaker state | Accepted (deferral) |
| [0013](0013-routes-reference-upstream-id.md) | Routes reference upstreams by `upstreamId` | Accepted |
| [0014](0014-auth-config-shape.md) | Route auth is a nested `auth: { required }` object | Accepted |
| [0015](0015-breaker-config-location.md) | Circuit-breaker settings: global default, per-upstream override | Accepted |
| [0016](0016-retry-config-semantics.md) | `maxAttempts` counts total attempts; optional backoff fields | Accepted |
| [0017](0017-route-matching-and-forwarding.md) | Route matching and path forwarding rules | Accepted |
| [0018](0018-client-error-codes.md) | Error codes for oversized and malformed requests and responses | Accepted |
| [0019](0019-upstream-url-joining.md) | Upstream URL joining and query forwarding | Accepted |
| [0020](0020-admin-authentication.md) | Admin API on a separate port with a bearer token | Accepted |
| [0021](0021-header-forwarding.md) | Header forwarding and trusted-proxy rules | Accepted |
| [0022](0022-operations-listener.md) | Separate operations listener for health, readiness and metrics | Accepted |
| [0023](0023-no-websockets-v1.md) | No WebSocket or protocol-upgrade support in v1 | Accepted |
| [0024](0024-breaker-failure-classification.md) | Circuit-breaker failure classification and counting | Accepted |
| [0025](0025-monorepo-tooling.md) | Monorepo tooling and TypeScript module setup | Accepted |
| [0026](0026-config-schema-defaults.md) | Config schema defaults, bounds and validation behavior | Accepted (review) |
| [0027](0027-request-ids.md) | The gateway always generates its own request IDs | Accepted |
| [0028](0028-gateway-implementation-notes.md) | Phase 1 gateway implementation choices | Accepted (review) |
| [0029](0029-dev-environment.md) | Mock upstreams and Docker Compose dev environment | Accepted |
| [0030](0030-shutdown-and-readiness.md) | Bounded graceful shutdown and readiness scope | Accepted |
| [0031](0031-api-clients-and-keys.md) | API clients and keys | Accepted |
| [0032](0032-local-rate-limiting.md) | Local token-bucket rate limiting | Accepted |
| [0033](0033-retries-and-breakers.md) | Retry executor and circuit breakers (Phase 3) | Accepted (review details) |
| [0034](0034-redis-rate-limiting.md) | Redis-backed distributed rate limiting (Phase 4) | Accepted (reviewed) |
| [0035](0035-phase5-scope.md) | Phase 5 scope: cache partitioning, deduplication, observability | Accepted |
| [0036](0036-response-cache-and-metrics.md) | Response cache and Prometheus metrics (Phase 5) | Accepted (reviewed) |
| [0037](0037-dashboard.md) | Dashboard: admin API, rolling window, static hosting | Accepted |
| [0038](0038-stats-window-implementation.md) | Stats window and admin contracts (dashboard step 1) | Accepted (review details) |
| [0039](0039-admin-listener-implementation.md) | Admin listener and API (dashboard step 2) | Accepted (review details) |
| [0040](0040-admin-ui-static-serving.md) | Admin UI static serving and security headers (dashboard step 3) | Accepted (review details) |
| [0041](0041-dashboard-scaffold.md) | Dashboard scaffold, tooling, API client and token gate (dashboard step 4) | Accepted (review details) |
| [0042](0042-dashboard-charts-and-screens.md) | Dashboard charts, screens and polling; Recharts confirmed by measurement (dashboard step 5) | Accepted (review details) |
| [0043](0043-dashboard-docker-e2e-ci.md) | Dashboard in Docker, Playwright end to end, CI (dashboard step 6) | Accepted (review details) |
| [0044](0044-deterministic-fault-scenarios.md) | Deterministic fault scenarios in Docker (real-data testing, step 1) | Accepted |
| [0045](0045-real-public-api-smoke-tests.md) | Real public API smoke tests (real-data testing, step 2) | Accepted |
| [0046](0046-k6-performance-suite.md) | k6 performance suite against the mock upstreams (real-data testing, step 3) | Accepted |
| [0047](0047-first-benchmark-results.md) | First full benchmark run and its findings (real-data testing, step 4) | Accepted (findings; Q13, Q15 open) |
| [0048](0048-redis-command-timeout-default.md) | Raise the Redis command timeout default to 350 ms (Q15) | Accepted |
| [0049](0049-q13-stampede-measured.md) | Cache stampede measured; request deduplication will be implemented (Q13) | Accepted (design plan next) |
| [0050](0050-request-deduplication.md) | Request deduplication (single-flight) for cache misses | Accepted (design; step 1 done) |
| [0051](0051-upstream-targets-and-load-balancing.md) | Upstream targets, load balancing, ejection and health checks | Accepted (implemented) |
| [0052](0052-toxiproxy-fault-recovery-suite.md) | Fault-recovery suite behind Toxiproxy | Accepted (implemented) |
| [0053](0053-redis-token-leasing.md) | Redis token leasing (opt-in) | Accepted (implemented, measured) |
| [0054](0054-distributed-tracing.md) | Distributed tracing and opt-in request IDs | Accepted (implemented; overhead not measured) |
| [0055](0055-linux-capacity-and-soak-tooling.md) | Capacity and soak on Linux: tooling | Accepted (tooling only, no results) |
| [0056](0056-playground-isolation-core.md) | Playground isolation core and gates G1-G9 | Accepted (implemented) |
| [0057](0057-request-records.md) | No request records; headers-and-counters panel | Accepted |
| [0058](0058-admin-read-additions.md) | Admin read filters (`stats?routes=`, `upstreams?ids=`) | Accepted (implemented; System/Keys/Configuration are Phase 3) |
| [0059](0059-playground-backend-and-data-handling.md) | Playground backend, UI and data handling | Accepted (not deployed) |
| [0060](0060-license-and-contribution-policy.md) | License (Apache-2.0) and contribution policy | Accepted |
| [0061](0061-site-labels-and-evidence.md) | Website feature labels and evidence rules | Accepted |
| [0062](0062-site-stack-and-prerender.md) | Website stack, static prerender, HTML check | Accepted (not deployed) |
| [0063](0063-release-process.md) | Release process (SemVer from 0.1.0, GHCR plan) | Accepted (plan; automation not implemented) |
| [0064](0064-sandbox-sizing-result.md) | Sandbox sizing result (pool matrix) | Accepted (GO at M = 48 on the second run) |
| [0065](0065-admin-read-views.md) | Read-only System, Keys and Configuration views | Accepted (implemented) |
| [0066](0066-admin-openapi.md) | Generated admin OpenAPI document | Accepted (implemented) |
| [0067](0067-cli-and-read-only-mcp.md) | CLI and read-only MCP server | Accepted (implemented, not published) |
| [0068](0068-website-redesign-and-setup-guide.md) | Website redesign, docs pages and setup guide | Accepted (not deployed) |
| [0069](0069-cookie-requests-bypass-the-cache.md) | Requests with a Cookie header bypass the cache | Accepted |
| [0070](0070-client-forwarding-headers-and-transport-hardening.md) | Drop client forwarding headers, refuse plaintext admin token, proxy-trust warning | Accepted |
| [0071](0071-encoded-separators-and-empty-segments.md) | Reject encoded separators and empty first segment after stripPrefix | Accepted |
| [0072](0072-config-input-hardening.md) | Configuration input hardening (no interpolation, parse errors, size cap, JSON-RPC codes) | Accepted (implemented) |
| [0073](0073-publishing-image-and-cli.md) | Publishing the gateway image (ghcr.io) and the `pulsegate` CLI (npm) | Accepted (implemented; not yet published) |
