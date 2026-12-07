# PulseGate: Product Discovery

Status: proposal for review. Nothing here is implemented. Evidence is the repository at 2026-11-02 (HEAD plus an
uncommitted working tree that contains items 1c-5 of `docs/plans/portfolio-improvements.md`; those are marked
*uncommitted*).

## 1. What PulseGate is today

A self-hostable HTTP API gateway (TypeScript, Node 24+, Fastify, undici). A request passes: validation → route match →
API-key auth → rate limit → cache (hit / lead / wait) → circuit-breaker permit → upstream attempt(s) with retry → cache
write → metrics and one log line. Three listeners: public `:8080` (proxy only), admin `:9090` (read-only API plus the
dashboard files, bearer token), operations `:9091` on 127.0.0.1 (`/health`, `/ready`, `/metrics`).

**Hard facts that shape the product plan**
- Configuration is **static YAML validated at startup** (ADR-0003). There is no runtime config API and no hot reload.
  Any "edit routes in the dashboard" feature would be new backend work and an ADR.
- The **admin API is read-only**: five GET endpoints (`stats`, `upstreams`, `routes`, `rate-limits`, `cache`), typed by
  `packages/admin-contract`. Stats are a bounded rolling window (5 min, 30 x 10 s buckets) **per instance**.
- API keys live in a **static clients file** of SHA-256 digests (ADR-0031). `pnpm keygen` makes a key; nothing
  creates or revokes keys at runtime.
- No accounts, tenancy, billing, hosted provisioning, TLS termination, WebSockets, or published image (GHCR is a
  deferred Phase 6 item). **No LICENSE, CONTRIBUTING or CHANGELOG yet.**
- The dashboard is Vite + React 19, plain History-API navigation, own CSS tokens (`src/design/tokens.css`), Recharts,
  strict CSP (no inline scripts or styles), 94.7 KB initial / 204 KB total gzip against budgets of 120 / 260 KB.

## 2. Feature inventory with status and public label

Internal classes: **V** implemented and verified, **I** implemented, not fully verified, **P** planned only,
**E** experimental. **Public labels** (what the website shows): **Available**, **Experimental**, **Planned**.
Rule: *Available* = in a tagged release, covered by tests and mutations, exercised end to end (Docker or real Redis),
documented. *Experimental* = implemented but missing one of: release soak, repeat measurements, verification against a
real external system. *Planned* = not implemented; shown only on the roadmap page.

| Capability | Class | Public label | Evidence and caveat |
|---|---|---|---|
| Longest-prefix routing, 404/405 | V | Available | ADR-0017; linear route scan |
| Streaming proxy, size limits, header hygiene, config-only upstreams | V | Available | ADR-0019/0021, 28 proxy tests, real-API byte identity |
| API-key auth (SHA-256 digests, expiry; rotation by file) | V | Available | ADR-0031; no runtime key management |
| Local token bucket | V | Available | ADR-0032 |
| Redis token bucket (Lua, server time), fail-open / fail-closed | V | Available | ADR-0034/0048; shared-budget smoke test (30 of 100) |
| Response cache, conservative rules | V | Available | ADR-0036 |
| Timeouts, bounded retries with jitter, idempotent methods only | V | Available | ADR-0033, 22 fault tests |
| Per-upstream circuit breaker | V | Available | ADR-0024/0033; per instance |
| Prometheus metrics, bounded labels | V | Available | ADR-0036 |
| Admin API (read-only) and dashboard (5 screens) | V | Available | ADR-0037-0043, Playwright e2e |
| Request coalescing (single-flight) | V (local) | Available once released | ADR-0050; 12 socket tests; Q13 re-run (one local report) |
| Multiple targets, load balancing, passive ejection, health checks | I | **Experimental** | ADR-0051; one local failover run, one local fault run |
| Redis token leasing (opt-in) | I | **Experimental** | ADR-0053; one local K8 run (20x fewer script calls) |
| Distributed tracing, opt-in request IDs | E | **Experimental, not a headline feature** | ADR-0054; hand-written exporter, never run against a collector |
| System, Keys, Configuration, Guides dashboard pages (read-only) | P | Planned | UI plan |
| Request record / "explain this request" | P | Planned | needs an ADR (ring buffer) |
| OpenAPI, CLI, MCP | P | Planned | DEVELOPER_INTEGRATIONS.md |
| Runtime config API, key management UI, hot reload | P (not planned) | not shown | would change config-as-code; separate decision |
| Hosted multi-tenant control plane, accounts, billing | out of scope | not shown | |

Experimental features never appear in the hero or the headline feature list; they appear on the feature page with the
label and the evidence link.

## 3. Evidence integrity

**What we may state, and from which committed file.** All numbers: Apple M5, Docker Desktop, gateway limited to 2 CPUs /
512 MiB, k6 in a container, mock upstreams, **single runs, not baselines**. Reports are generated from raw files by
`scripts/bench-report.ts`; the committed `.md/.json` in `benchmarks/reports/` are the source for every chart.
- Overhead vs direct: +0.1-0.6 ms p50, +2-3 ms p99 at 250-1,000 rps, 0 errors (`20261024T105735Z`).
- Cache hit path 500 rps: p99 1.44 ms; hits agree across k6, `/metrics` and admin API (same report).
- Request coalescing: bursts of 50 and 200 -> 1 upstream call; herd 151 -> 1 per refill (`20261031T052933Z`).
- Redis leasing: script calls 37,502 -> 1,878 at 500 rps over 2 instances; accepted count inside the derived interval
  (`20261031T060322Z`). Experimental.

**Reconciling the Linux status (the earlier "no Linux numbers" was too coarse).**
| Item | Fact |
|---|---|
| Linux diagnostic CI run | GitHub run 40100183226 (`20261024T135514Z-gha-ubuntu-full`), a shared `ubuntu-latest` runner. It was used **only** to count Redis-limiter 503s and event-loop stalls for ADR-0048 (7 windows with stalls >= 50 ms). Its report was **not committed** (ADR-0046: CI numbers are never published); the artifact had 30-day retention and may no longer exist. |
| Committed Linux reports | **None.** `benchmarks/reports/linux/` contains only a README. |
| Linux capacity / soak | tooling exists (ADR-0055); the workflow has **never run**. |
| What the site may say | the committed macOS reports with their environment; and, in the Redis-timeout explanation, the ADR-0048 sentence that stalls of 50 ms or more were also seen on a shared Linux runner. It must not show Linux latency or throughput numbers. |

**The 350 ms Redis command timeout (ADR-0048), stated consistently.** Default `rateLimit.redis.commandTimeoutMs` is 350 ms.
It was raised from 50 ms by a rule fixed before measuring (2x the largest stall observed, 163.7 ms): at 50 ms two of ten
Mac windows had fail-closed 503s coinciding with event-loop stalls; at 350 ms ten Mac windows had none. The trade-off: a
hung Redis is detected after up to 350 ms, and in fail-closed mode requests can be rejected for that long. The website
presents it as a configurable default with its reason, never as a reliability guarantee.

Not claimable anywhere: single-instance capacity, Linux numbers, tracing overhead, "requests per second in production".

## 4. Positioning

**Problem.** Every team that fronts upstream APIs re-implements the same reliability middleware: keys, rate limits,
retries, timeouts, breakers, caching, metrics, usually inconsistently and per service. The failures that hurt are
subtle: retry storms on a slow upstream, a cache stampede on expiry, a limiter that double-spends across instances,
a retry of a non-idempotent POST.

**Who feels it.** Backend engineers and small teams operating several upstreams (including paid or rate-limited
third-party and AI APIs) who want one control layer without adopting a full API-management suite.

**Why not write middleware.** The hard parts here are the interactions (deadline-aware retries + breaker permits +
single-flight + limiter order), and PulseGate ships them with documented invariants, a mutation-tested suite and
reproducible benchmarks.

**Differentiation we can defend**
1. Behaviour is **explainable**: every guarantee has an ADR, a test and a mutation; every response carries headers that
   say what happened (`X-Cache`, `X-RateLimit-*`, `Retry-After`, request ID).
2. **Correctness under failure** is tested at the network level (Toxiproxy), not just unit level.
3. **Honest measurement**: reports are generated only from raw files, with gates; no unmeasured numbers.
4. Small, self-hostable, config-as-code, one Docker command.

**One sentence.** "A small, self-hosted API gateway that makes your upstream calls reliable (rate limits, caching,
retries, circuit breakers) and shows you exactly what it did."

**Do not claim:** enterprise API management, a developer portal, multi-tenancy, service mesh, WebSocket/gRPC support,
global (cross-instance) breakers or cache, production-scale throughput.

## 5. Audiences and what each cares about

| Audience | Hook | Needs from the site |
|---|---|---|
| Indie / solo | one `docker compose up`, keys in a file | quickstart, tiny config, what it costs to run |
| Backend engineers | retries/breaker semantics, cache rules | architecture and invariants, ADRs, benchmark method |
| Small teams, several upstreams | one place for limits, health, metrics | dashboard tour, Prometheus, multi-instance Redis story |
| AI / API-heavy apps | protect paid upstreams: coalescing, caching, rate limits, backoff | scenario pages for "slow LLM-style upstream" (honest: we have mock upstreams, not LLM-specific features) |
| Platform engineers | failure behaviour, limits, security model | fault-suite results, security posture, listeners, limits |

## 6. Limitations to state on the site
Per-instance breaker/cache/stats; static config (restart to change); the Redis command timeout default is 350 ms (a hung
Redis is noticed after up to that long; ADR-0048); one event loop per process, capacity unknown; no
TLS termination; HTTP/1.1 only; read-only admin; Redis is a hot-path dependency for the Redis limiter (leasing is opt-in
and young). Stating these is part of the differentiation.

## 7. Preconditions before a public launch (Phase 0, a gate)
Commit the working tree; **choose and add a LICENSE** (the repository currently has none, so by default nobody may reuse
it); CONTRIBUTING; CHANGELOG; SECURITY.md; decide the image registry (GHCR, D3 in `docs/plans/phase6.md`). Running the
Linux workflow is optional for launch: if it has not run, the site simply carries no Linux numbers.
