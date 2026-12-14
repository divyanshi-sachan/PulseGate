# PulseGate — Claude working guide

PulseGate is a self-hostable **API gateway & reliability platform** (TypeScript/Node). It sits between
clients and upstream HTTP services and provides: routing, API-key auth, token-bucket rate limiting
(local + Redis), response caching, timeouts, bounded retries, per-upstream circuit breakers, and
Prometheus metrics + a React dashboard. Solo-developer, open-source, interview-grade project:
**every feature must be testable, observable, and explainable.**

## Source-of-truth documents (read before designing anything)

| File | What it is | Authority |
|---|---|---|
| [prd.md](prd.md) | Product requirements: goals, scope (P0/P1/out), FR-01..FR-08, milestones | *What* and *why* |
| [system_design_specification.md](system_design_specification.md) | HLD + LLD: interfaces, class diagrams, patterns, pipeline order, ADR list | *Shape* of the system |
| [technical_implementation.md](technical_implementation.md) | Stack, monorepo layout, request lifecycle, config contract, metrics, roadmap | *How* to build it |
| [docs/adr/](docs/adr/README.md) | Architecture Decision Records | **Overrides the specs** where they conflict |
| [docs/context/STATE.md](docs/context/STATE.md) | Current phase, what's done, what's next | Live status |
| [docs/context/OPEN_QUESTIONS.md](docs/context/OPEN_QUESTIONS.md) | Spec gaps/conflicts awaiting a decision | Don't guess past these |
| [docs/context/SESSION_LOG.md](docs/context/SESSION_LOG.md) | Append-only journal of each working session | History |

Precedence when sources disagree: **accepted ADR > technical_implementation.md > system_design_specification.md > prd.md**.
If you find a new conflict, add it to OPEN_QUESTIONS.md instead of silently picking one.

## Context protocol (how decisions survive between sessions)

A `SessionStart` hook injects STATE.md, open questions, the ADR index and the latest session-log
entries automatically (also after `/compact`). Keep those files accurate — they *are* the shared memory.

1. **Decision made → record it immediately.** Any choice that a future session could make differently
   (schema shape, library, algorithm detail, header name, default value, error code) gets an ADR via
   `/adr`. Small choices can be one-paragraph ADRs. Never leave a decision only in chat.
2. **Deviation from a spec → ADR that says so** ("Supersedes technical_implementation.md §8 example").
3. **Gap found → OPEN_QUESTIONS.md** with a proposed default. Ask the user if it blocks the current task.
4. **End of a working session → `/handoff`** (updates STATE.md + appends SESSION_LOG.md). A `Stop` hook
   reminds you if you edited files but didn't log the session.
5. Before finishing a feature, run `/spec-check` (spawns the `spec-reviewer` agent).

## Non-negotiable invariants

These come straight from the specs; violating one requires an ADR first.

- **Pipeline order:** request validation → route match → **auth → rate limit → cache lookup** →
  circuit-breaker check → upstream (timeout + retry inside) → cache write → observation.
  Cache hits must never bypass rate limiting. Every exit path records metrics and cleans up.
- **Hot path never touches PostgreSQL.** Redis is optional in single-instance mode.
- **Retries:** bounded attempts (`maxAttempts` = total incl. first, ADR-0016), exponential backoff **with jitter**, never exceed the request deadline,
  **no automatic retry of non-idempotent methods** unless an explicit idempotency mechanism is configured.
- **Circuit breaker:** one per upstream, in-memory per instance (MVP). States CLOSED/OPEN/HALF_OPEN,
  bounded half-open probes, transitions centralized, logged and metered. Consecutive failures per attempt (ADR-0024);
  4xx (upstream or gateway), client aborts and `CIRCUIT_OPEN` never count; `UPSTREAM_RESPONSE_TOO_LARGE` counts once, no retry.
- **Rate limiting:** `RateLimiter` Strategy interface; local = per-instance (not global); Redis = single
  atomic Lua script using **Redis server time**; Redis outage → explicit `fail-open | fail-closed`, never silent.
- **Caching:** conservative by default — GET + success only, TTL + size + entry bounds, concurrent misses on one key
  make one upstream call (single-flight, ADR-0050; never across clients, never for non-storable responses), respect
  `private`/`no-store`, never cache personalized data under a shared key, no credentials in keys.
- **Security:** never log/label/cache raw API keys, their digests or auth headers; store only SHA-256 digests (ADR-0031); admin on its own port with an `ADMIN_TOKEN` bearer (ADR-0020);
  upstreams only from validated config — routes reference them by `upstreamId` (ADR-0013), `baseUrl` http/https and path-only, never from requests (SSRF); raw-path forwarding with dot segments and encoded `/` `\\` rejected (ADR-0019, 0071); client `Forwarded`/`X-Real-IP`/`X-Forwarded-*` dropped (ADR-0070);
  strip hop-by-hop headers and `X-API-Key` before forwarding, `Authorization` only on opt-in, `X-Forwarded-*` only from
  `server.trustedProxies` (ADR-0021); no protocol upgrades / WebSockets / CONNECT in v1, rejected with 400 (ADR-0023); request/response size limits;
  secrets only via env (`.env.example` is committed, `.env` never is).
- **Errors:** typed `GatewayErrorCode` + HTTP status + `requestId` in one normalized JSON shape;
  no stack traces to clients. Full registry in ADR-0018: 400 malformed / 401 auth / 404 route / 405 method /
  413 body too large / 429 limit / 502 conn failure or `UPSTREAM_RESPONSE_TOO_LARGE` / 503 circuit open / 504 timeout / 500 internal.
  Gateway-decided 4xx never count as upstream failures.
- **Listeners (ADR-0020, 0022):** public 8080 = proxy only; admin 9090 = `/admin/*`; operations 9091 on 127.0.0.1 =
  `/health`, `/ready`, `/metrics`. Nothing operational or administrative on the public port.
- **Metrics:** bounded label cardinality only (route id, status class, outcome, cache result); `GatewayMetrics` maps
  anything unknown to `unmatched`/`unknown`/`other`. A new metric needs a row in ADR-0036's table.
  Never request IDs, keys, or raw URLs as labels.
- **Benchmarks:** never publish or write a number that wasn't measured. Record hardware, versions, config, workload.
  Numbers come only from `scripts/bench-report.ts` output of a full local run; quick/CI numbers are never published;
  performance thresholds stay informational until repeatable baselines exist (ADR-0046).
- **Scope discipline:** finish proxy → rate limiter → reliability before dashboard or distributed extras.
  Out of scope: K8s operator, service mesh, billing, ML, multi-region, SSO.

## Stack & layout (see technical_implementation.md §3, ADR-0025)

Node.js + TypeScript, pnpm workspaces, Fastify (typed hooks), Undici, ioredis, Zod (runtime source of
truth; infer TS types from schemas), Vitest + `fastify.inject`, k6, Docker Compose, React dashboard.

```
apps/gateway  apps/dashboard
packages/{config,rate-limiter,cache,reliability,observability,shared,testing}
examples/mock-upstreams  config/routes.example.yaml  tests/{integration,e2e}  benchmarks/{k6,reports}
```

Packages expose small public interfaces; the gateway composes interfaces, never imports internals.
Each package: `package.json` exporting `"@pulsegate/source": "./src/index.ts"` then `dist`, a `tsconfig.build.json`
extending the base, and `src/index.ts` as the only public entry. Relative imports use `.ts` extensions; no enums,
namespaces or parameter properties (`erasableSyntaxOnly`). Existing: `packages/shared` (error registry),
`packages/config` (Zod schema + loader; defaults in ADR-0026, documented in `config/routes.example.yaml`).
`packages/rate-limiter` (RateLimiter strategy + LocalTokenBucketLimiter, ADR-0032),
`packages/reliability` (CircuitBreaker + registry, retry policy; ADR-0033),
`packages/testing` (dev-only: Testcontainers Redis + fault-injecting TcpProxy),
`packages/admin-contract` (browser-safe Zod contracts for /admin/api/*, shared with the dashboard; ADR-0038),
`packages/playground-core` (playground isolation: lease pool, cleanup, clean predicate, metric scoping; gates G1-G9 in
its `test/`; ADR-0056),
`apps/playground-api` (playground backend over the core, serves the site; ADR-0059; the UI is `apps/site/src/playground/`),
`packages/cli` (the `pulsegate` command) and `packages/mcp` (optional read-only MCP server; ADR-0067; admin OpenAPI in
`docs/openapi/`, regenerate with `pnpm openapi:gen`, ADR-0066),
`packages/cache` (MemoryResponseCache + cacheability rules; ADR-0036), `packages/observability` (bounded Prometheus
metrics, served at `/metrics` on the operations listener; ADR-0036),
`apps/gateway` (upstream targets with load balancing, ejection and active checks, ADR-0051; opt-in Redis token leasing, ADR-0053; opt-in tracing, ADR-0054; Fastify listeners, admin API on 9090 only with `ADMIN_TOKEN` ≥ 32 chars, ADR-0039; dashboard files at `/admin/ui/` from `PULSEGATE_ADMIN_UI_DIR`, ADR-0040; validate → match → ApiKeyAuthenticator → rate limit → ProxyService executor with
breaker permits and retries; ADR-0028, 0031, 0033). New workspace packages must also be added to the Dockerfile's manifest COPY list.
Clients file (`PULSEGATE_CLIENTS`, example `config/clients.example.yaml`) holds SHA-256 key digests only.
Unit tests sit next to code in `src/`; socket-level integration tests with mock upstreams in `apps/gateway/test/`.
`apps/dashboard` (React 19 + Vite 8, browser code: own tsconfig, jsdom Vitest project, react-hooks lint; validates
every API response with `@pulsegate/admin-contract`; tokens in `packages/design` (shared with the website, ADR-0062); strict CSP, so no inline
scripts or styles; data shaping only in `src/data/`, colours only via CSS classes; polling via `usePoll`; ADR-0041, 0042).
`examples/mock-upstreams` (dev/demo upstream with `_delay`/`_status`/`_reset`/`_bytes`/`_failRate` query faults, and the
deterministic `_failTimes=<n>&_key=<k>` for exact retry/breaker tests, ADR-0044).
Docker: one multi-stage `Dockerfile` (targets `gateway` incl. the dashboard at `/app/ui`, `mock-upstreams`); Compose mounts
`config/routes.example.yaml`; overrides `docker-compose.{distributed,dashboard,e2e}.yml` (ADR-0034, 0043). Dashboard code must
import `./zod-config.ts` first in `main.tsx` (Zod jitless, strict CSP).
When changing config: update schema, ADR-0026, the example YAML and the defaults test together.

## Coding conventions

- Strict TypeScript; no `any` in public interfaces. Zod schema first, `z.infer` for types.
- Inject clocks (`now()`/monotonic) and randomness (jitter) — **tests use fake clocks, never sleeps.**
  Exception: real-Redis tests use the Redis server clock, so they use short real waits (ADR-0034).
- Every component ships with unit tests covering its failure behavior (see system_design §15 table).
- **Every new guarantee gets a mutation entry** in `scripts/mutation-check.ts` (re-introduce the bug, require a red suite).
  CI (`.github/workflows/ci.yml`) runs check + mutations + build + the distributed smoke test.
- Integration tests use real Redis (test container) and mock upstreams that can delay/reset/5xx.
- Bound everything: maps, queues, retries, concurrency, body sizes. Enforce size limits while streaming, never by buffering.
- **Never run `pnpm deploy` in the local checkout.** It turns `node_modules` into a production install and later
  `pnpm` scripts abort silently (ADR-0029). Fix: `pnpm install --config.confirmModulesPurge=false`.
- Don't trust `@types/node` nullability for stream callbacks (`pipeline` passes `undefined` on success); use
  `instanceof Error`. Assert on real log output (`captureLogs()` in the gateway test harness) when logging matters.

## Commands

```bash
pnpm install          # install workspace deps (Node >=24, pnpm 11)
pnpm check            # format:check + lint + typecheck + test (run before every commit)
pnpm test             # vitest run (all packages); pnpm test:watch for watch mode
pnpm vitest run packages/shared   # one package / file filter
pnpm lint             # eslint (typescript-eslint strictTypeChecked)
pnpm typecheck        # tsc --noEmit over the whole repo
pnpm format           # prettier --write (markdown is excluded)
pnpm build            # tsc per package → dist (topological)
pnpm keygen --client <id>   # new API key (shown once) + SHA-256 snippet for the clients file (ADR-0031)
pnpm --filter @pulsegate/gateway dev   # run gateway from source (PULSEGATE_CONFIG, LOG_LEVEL)
pnpm site:check-html  # prerender apps/site and check HTML, SEO, CSP, links and claims (also in CI)
pnpm dev:up           # docker compose up --build: gateway :8080 + orders/payments mocks (ADR-0029)
pnpm dev:down         # docker compose down
pnpm site:preview     # build and serve the website on http://localhost:4200 (UI rules: skill aesthetic-ui-ux)
pnpm dev:playground   # local live playground on http://localhost:4100/playground/ (pnpm playground:down)
pnpm dev:distributed  # + Redis and a second gateway on :8081 sharing one budget (ADR-0034)
REQUIRE_REDIS_TESTS=1 pnpm test   # fail instead of skipping when Docker/Redis is unavailable (CI does this)
pnpm test:mutations   # curated mutation suite: each re-introduced bug must fail the tests (also in CI)
pnpm bench:stats      # stats-window heap vs formula, one child process per config (also in CI)
pnpm --filter @pulsegate/dashboard dev   # dashboard on Vite, proxying /admin/api to a gateway on :9090
pnpm bundle:check     # after pnpm build: dashboard JS budget (initial ≤ 120 KB, total ≤ 260 KB gz) + no inline code (also in CI)
pnpm dev:dashboard    # docker compose stack + admin listener on 127.0.0.1:9090 (local-only ADMIN_TOKEN, see README)
pnpm test:e2e         # fresh Docker stack + cross-container admin check + Playwright, always torn down (also in CI)
pnpm test:failover    # Docker: kill 1 of 3 replicas under 200 rps, correctness gates (ADR-0051)
pnpm test:faults      # Docker + Toxiproxy: fault scenarios T1-T6 (ADR-0052/0053), always torn down
pnpm test:real        # opt-in: R1–R9 through the gateway against Postman Echo + httpbin, ≤ 30 requests (REAL_API_ONLY=echo|httpbin)
pnpm bench            # opt-in k6 suite vs mocks (BENCH_PROFILE=quick|full, BENCH_ONLY=K4,K5); report from raw files only (ADR-0046)
pnpm bench:inspect    # k6 script validation, no load (also in CI)
scripts/smoke-distributed.sh      # with dev:distributed running: exactly 30/100 pass across 2 instances
```

## Git workflow

- **Claude commits and pushes to `main` at checkpoints** (user decision 2026-12-07), only when `pnpm check` passes.
  Commits use the user's git identity only: no Claude mention and no `Co-Authored-By` line.
- Remote: `origin` → https://github.com/divyanshi-sachan/PulseGate (branch `main`).

## Project slash commands

- `/adr <title>` — record a decision (next number, template, index, resolve open question).
- `/handoff` — update STATE.md and append a SESSION_LOG.md entry.
- `/spec-check` — review current changes against specs, invariants and ADRs.
