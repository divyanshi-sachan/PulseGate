# Project State

_Last updated: 2026-12-07 (build-out complete and verified; deployment and release left to the owner)_

## Autonomous run (2026-12-07, current)
- Owner's decisions: Claude commits and pushes at green checkpoints (no Claude attribution); build all code, deploy nothing.
- Pushed: `15f12ef` (pending month of work) and `0d19be5` (admin `buckets=`, new lag budget). 823 tests and mutations green.
- Request records: not merged, headers-and-counters panel (ADR-0057).
- Pool matrix: GO at M = 48 (ADR-0064), pushed in `36574c1`. Milestone 0 complete.
- All planned code is merged: Milestone 0 and 1, site, playground backend and UI (ADR-0059), System/Keys/Configuration/
  Guides screens, admin OpenAPI, CLI and MCP (ADR-0065 to 0067). 897 tests. Nothing is deployed or published.
- Website redesigned with docs pages and a browser setup guide (ADR-0068); `pnpm site:preview`. Design skill:
  `.claude/skills/aesthetic-ui-ux`.
- Open for the owner: host and domain, a public deployment (TLS, TRUST_PROXY, privacy review, capacity run), tagging
  `v0.1.0` and publishing images, Linux benchmark runs, and the deviations listed in ADR-0059/0062/0067.

## Trial fixes (2026-12-09)
- Real-app trial found a cache leak: requests with different Cookie headers shared an entry. Fixed (ADR-0069, mutation
  `cache-with-cookie`). Setup guide gained HEAD, browser preflight, Authorization pass-through, a real test path and a
  staleness note. Still open: no-clone install (published image/CLI, GitHub import) awaits owner approval to publish.

## Agent team run (2026-12-14, in progress)
- Specialist agents and orchestrator playbook added (`.claude/agents`, `.claude/skills/orchestrate`). Wave 1 fixes are in the
  working tree and uncommitted until `pnpm check`, mutations and the site check pass. ADR-0070 (forwarding headers, CLI transport, proxy-trust warning) and ADR-0071 (encoded separators) are accepted.

## Release v0.1.0 (2026-12-14)
- Tag `v0.1.0` pushed; the release workflow published `ghcr.io/divyanshi-sachan/pulsegate:0.1.0` and `:latest` (amd64+arm64,
  public, anonymous pull and run verified). Setup guide and quickstart now use the image (ADR-0073).
- CLI (`pulsegate` on npm): bundle and pack proof pass, but NOT published: it needs an `NPM_TOKEN` repo secret (or the owner's
  `npm login`); then re-run the workflow for the tag or publish `dist-publish/pulsegate` by hand.

## Portfolio improvements (2026-10-31, `docs/plans/portfolio-improvements.md`)
- **Done, uncommitted until the user commits:** item 1 steps (c) active health checks, (d) admin contract + dashboard targets,
  (e) Docker failover test (ADR-0051); request-dedup steps 3 (stats/admin/dashboard `coalesced`) and 4 (Q13 re-run: 1 upstream
  call per burst/refill, report `benchmarks/reports/20261031T052933Z-apple-m5-full`) (ADR-0050); item 2 Toxiproxy suite T1–T6
  (ADR-0052, `pnpm test:faults`); item 3 Redis token leasing (ADR-0053; the K8 lease benchmark scenarios exist but were not run).
- **Item 4 (tracing, ADR-0054):** built (hand-written W3C/OTLP tracer, no OTel SDK; deviation recorded), tests only, no collector run. **Item 5 (ADR-0055):** tooling only (workflow, aggregator, soak scenario); no Linux results. Full check 717 tests, 119 mutations, e2e green. Updated audit: `docs/audit/2026-10-31-cisco-audit-update.md`. Next: the user commits; then run K8 lease scenarios and the Linux workflow.

## Product and UI plan (2026-11-02, proposal, awaiting approval)
Revision 2 (2026-11-02) applied the review: lane/generation sandbox sets with a verified-clean predicate, read-only allowlisted
dashboard endpoints, Available/Experimental/Planned labels, Phase 0 launch gate; open decisions R1-R8 in the roadmap.
Five documents in `docs/product/` (PRODUCT_DISCOVERY, UI_UX_STRATEGY, LIVE_DEMO_ARCHITECTURE, DEVELOPER_INTEGRATIONS,
UI_IMPLEMENTATION_ROADMAP). No code changed. Five decisions need the user's approval (site stack, demo architecture,
bot protection and hosting, dashboard scope, integration order); ADRs are written once they are decided. The K8 lease run
and coverage (94.7 % statements) were measured on 2026-10-31 (ADR-0053, audit update).

## Milestone 0 (started 2026-11-03, in progress)
Confirmed gate reading: G1-G9 first against an isolation core; BFF service and UI after. Items A, B (sandbox generator), C (admin filters) and F (prerender spike, worktree; custom script recommended) done; A = (Apache-2.0 LICENSE, CONTRIBUTING,
CHANGELOG, SECURITY, ADR-0060/0063) done in the working tree. B (sandbox generator), C (admin filters, ADR-0058), E (request-record
prototype, worktree) and F (prerender spike, worktree) are running; D (pool matrix) follows B+C. Nothing committed.

## Current phase
**Phase 5 — Caching and observability: complete** (cache, `/metrics`, admin API and dashboard; ADR-0036–0043).
The dashboard e2e passes locally against Docker; the new CI `e2e` job runs on the next push. Next: **Phase 6**, starting with
**testing on real data** per `docs/plans/real-data-testing.md` (approved): step 1, deterministic Docker faults F1–F6,
is **done** (ADR-0044); step 2, real public API smoke tests R1–R9, is **done** (ADR-0045, opt-in `pnpm test:real`);
step 3, the k6 suite, is **done** (ADR-0046, opt-in `pnpm bench`); step 4 is **done**: first full report committed (ADR-0047). It found intermittent fail-closed 503s from the 50 ms Redis
command timeout during VM stalls (Q15), and Q13 needs a stampede scenario. Q15 is resolved: the default is now 350 ms (ADR-0048, measured on Mac and Linux CI). Q13 is decided (ADR-0049): the measured stampede (151 upstream calls per refill) meets the rule, so request
deduplication will be implemented. Design approved (ADR-0050, D1–D3 by the user); step 1 is done: `InflightFills` and the config
bounds. Step 2 is done: the gateway coalesces concurrent misses (12 socket tests, `COALESCED` result, metrics, log).
Next: step 3, stats window, admin contract and dashboard. License and release work deferred.

## Done
- Product, system-design and implementation specs written.
- ADRs 0001–0012 seeded from decisions already stated in the specs.
- Config schema decisions settled: ADR-0013 (upstreamId, Q1), 0014 (auth shape, Q2), 0015 (breaker config, Q4),
  0016 (retry semantics, Q5), 0017 (route matching/forwarding, Q7).
- Error registry + admin auth (ADR-0018, 0020; Q10) and exact upstream URL joining (ADR-0019) settled.
- Header forwarding (ADR-0021, Q16) and operations listener (ADR-0022, Q15) settled; ADR-0018 amended with
  `UPSTREAM_RESPONSE_TOO_LARGE`. **Phase 1 is fully unblocked.**
- No WebSockets in v1 (ADR-0023) and breaker failure rules (ADR-0024, Q12) settled; Phase 3 needs only Q11 now.
- Spec gaps/conflicts catalogued in OPEN_QUESTIONS.md.
- Monorepo scaffold: TS 6.0.3 strict, ESLint 10 + typescript-eslint, Prettier, Vitest 5; `packages/shared` with
  `GatewayError` + registry and 5 tests (ADR-0025).
- `packages/config`: schema for ADRs 0013–0024, loader (YAML/JSON), actionable `ConfigError`, example config, 51 tests (ADR-0026).
- `apps/gateway`: routing, header forwarding, streaming size limits, timeouts, upgrade rejection, ops listener; 57 tests (ADR-0027, 0028).
- `examples/mock-upstreams` (8 tests), Dockerfile, docker-compose.yml, README quickstart (ADR-0029, accepted after review).
- Bounded graceful shutdown + readiness scope (ADR-0030); false mid-stream warning fixed. `pnpm check`: 129 tests.
- Phase 2: clients file + `pnpm keygen` (ADR-0031), `ApiKeyAuthenticator`, `packages/rate-limiter` with
  `LocalTokenBucketLimiter`, rate-limit headers and 429 (ADR-0032); review hardening tests added. `pnpm check`: 183 tests.
- Phase 3: `packages/reliability` (breaker State machine with permits, retry policy), executor in ProxyService
  (attempt timeouts, full-jitter retries for GET/HEAD/OPTIONS, 503 CIRCUIT_OPEN), normalized parser errors (ADR-0033). 223 tests; review added retained-response and socket tests (229).
- Phase 4: Lua token bucket on Redis server time, `ResilientRateLimiter` (fail-closed 503 / fail-open degraded local),
  Redis readiness ping, `packages/testing`, `pnpm dev:distributed` (ADR-0034).
- ADR-0034 review: startup fails without Redis, credential redaction, single-flight readiness with status body, TTL lower
  bound; CI workflow + automated mutation suite (16 mutations) + distributed smoke script. 253 tests.
- Phase 5: `packages/cache` (per-client keys, shared opt-in, tee-on-miss, LRU by entries+bytes), `packages/observability`
  (`/metrics`, bounded labels), X-Cache/Age headers (ADR-0036). 294 tests, 21 mutations. First CI run green.
- ADR-0036 review: freshness gaps fixed (Expires, Age, malformed max-age, response Pragma, receipt time); review tests
  for memory/streaming/metrics; 312 tests, 25 mutations.

## Dashboard plan (`docs/plans/dashboard.md`, approved 2026-10-24): all steps done
0. Review Claude-chosen details: ADR-0026, 0028, 0033.
1. ~~Contracts + `StatsWindow` + benchmark~~ **done** (ADR-0038).
2. ~~Admin listener (ADR-0020), auth, `/admin/api/*` endpoints + socket tests~~ **done** (ADR-0039).
3. ~~Static UI serving + security headers~~ **done** (ADR-0040).
4. ~~`apps/dashboard` scaffold, tokens, API client, token gate, bundle budget~~ **done** (ADR-0041; Recharts comes with step 5).
5. ~~Charts + `chart-data` + screens + component/contract tests; re-measure the bundle~~ **done** (ADR-0042: 94.6 / 203.9 KB gz, Recharts kept).
6. ~~Compose dashboard override + Playwright e2e + CI + Docker verification + docs~~ **done** (ADR-0043).

**Phase 5 exit criterion met** (socket tests + Playwright against Docker). Next: **Phase 6, release and benchmarks**.

Exit criteria: dashboard data matches the gateway's observed behavior in integration tests.

## Blockers / risks
- No open questions block current work (OPEN_QUESTIONS.md: all resolved).
- Repo: `main` tracks `origin` (github.com/divyanshi-sachan/PulseGate). The user commits and pushes (see CLAUDE.md › Git workflow).
