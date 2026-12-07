# PulseGate: UI Implementation Roadmap (revision 4)

Approved by the review: Vite + React with real static prerendering; leased slots on a shared sandbox **subject to proven
isolation**; read-only dashboard additions; OpenAPI -> CLI -> optional read-only MCP; Phase 0 gates public launch.

Nothing below is started. Each phase ends in a commit point with `pnpm check`, mutations where a guarantee is added, an
ADR for each decision, and doc updates (the repository's working rules).

## 1. Technical architecture

**Frontend stack decision.** The only existing frontend is `apps/dashboard`: React 19 + Vite 8, plain CSS driven by
`tokens.css` (no Tailwind, no Next.js, no router library), Recharts, Zod contracts, Vitest/jsdom, Playwright e2e,
strict CSP, a gzip bundle budget. Recommendation: **stay on Vite + React + the same CSS tokens**; do not introduce Next.js or
Tailwind. The site needs static prerendering for SEO, which a Vite-based static generator (e.g. `vite-react-ssg`) provides
without a new runtime. Documented alternative: Astro (better content ergonomics, new tool); decision D2 below.

```
packages/design            tokens.css, base.css, type scale, icons (moved from apps/dashboard/src/design)
packages/ui                shared React components: Button, Badge, Kpi, CodeBlock, Tabs, TimeSeriesChart, Sparkline,
                           StatusBadge, ChartTable, RequestTimeline, PipelineDiagram, HeaderList
apps/dashboard             unchanged app, imports design + ui; new screens (System, Keys, Configuration, Guides)
apps/site       (new)      marketing, /architecture, /performance, /docs (Markdown from docs/), /playground SPA
apps/playground-api (new)  BFF (Fastify): sessions, slots, scenarios, SSE; imports admin-contract
scripts/gen-sandbox-config.ts (new), docker-compose.playground.yml (new), config/*.sandbox templates
packages/cli (new, Phase 4) pulsegate CLI; packages/mcp (new, Phase 4, optional)
```
Communication: site (static) -> `playground-api` over HTTPS (same origin via Caddy, `/api/*`) -> sandbox gateway
(internal). Dashboard talks to **its own gateway's** admin API as today (same origin, bearer token). The site never talks
to a gateway directly. Docs pages are built from repository Markdown (single source), the config reference and admin API
reference are generated from the Zod schemas so they cannot drift (CI check).

Deployment: site and docs = static hosting from CI on tags; playground = one VM with Compose (see
LIVE_DEMO_ARCHITECTURE.md); dashboard ships inside the gateway image as today (`/app/ui`). Bundle budgets: site pages
get their own budget (initial JS <= 100 KB gzip for marketing pages; the playground is a separate lazy route).

## 2. Phases

### Phase 0: public-launch prerequisites (a gate; no UI work)
| Item | Decision / content |
|---|---|
| Commit the pending tree | the user commits; `pnpm check` green |
| **LICENSE** | **must be chosen explicitly before anything is public** (the repo has none, so reuse is currently not permitted). Options: MIT (simplest), Apache-2.0 (explicit patent grant, recommended for infrastructure software), AGPL-3.0 (protects against closed hosted forks, deters adoption). Decision R1. |
| CONTRIBUTING.md | setup (`pnpm install`, `pnpm check`), the ADR workflow, test and mutation expectations, no-secrets rule, commit style; whether to require DCO sign-off (R1) |
| CHANGELOG.md | Keep a Changelog format, SemVer; start at `0.1.0` (not `1.0.0`) because Experimental features exist; a release process note (tag -> CI -> image) |
| SECURITY.md | private vulnerability reporting address, supported versions |
| Image registry | GHCR on `v*` tags (D3 in `docs/plans/phase6.md`), multi-arch |
| Evidence | the committed benchmark reports are the only source for site numbers; no Linux numbers unless the Linux workflow has produced committed, labelled reports |
| Exit | LICENSE present, docs list the three labels, `main` tagged `v0.1.0` |

### Phase 1: product foundation (site, design system, docs entry)
- **Spike first (1-2 days):** prove the prerender path with a throwaway page: `vite-react-ssg` (or a small custom
  `renderToString` build step) must output complete HTML for a React page, hydrate it, and pass the HTML check below. If it
  cannot, fall back to the custom prerender script (still Vite + React; Astro stays the documented alternative).
- Extract `packages/design` and `packages/ui` from the dashboard with **no visual change** (dashboard e2e and screenshots
  stay green).
- `apps/site`: Home, Architecture (interactive diagram), Performance (HTML tables first, charts as enhancement, both
  generated from committed `benchmarks/reports/*.json`), Docs shell (Quickstart, generated Configuration and Admin API
  references, Concepts from ADRs), Features page with Available / Experimental / Planned labels, Roadmap page, Playground
  shell (privacy, quotas, availability and capacity text).
- **HTML/SEO acceptance (`pnpm site:check-html`, in CI):** with JavaScript disabled, each page's generated HTML contains its
  `<h1>`, description, canonical URL, Open Graph tags, the feature list with labels, the benchmark tables and the quickstart
  commands; `sitemap.xml`, `robots.txt` and JSON-LD exist; internal links resolve. Mutation: remove a section from the
  prerender and require a red check.
- Evidence checks: every figure on the Performance page equals the value in its source JSON; each chart caption names
  the environment (Apple M5, Docker Desktop, 2-CPU gateway), "single run" and the report id; Experimental items carry the label
  wherever they appear; a test greps the site for forbidden phrases ("production-ready", "requests per second" without
  an environment, "Linux" numbers).
- Files: new `apps/site`, `packages/design`, `packages/ui`; edit dashboard imports, `pnpm-workspace.yaml`, `Dockerfile` manifest list, CI.
- Tests: component tests, link checker, axe on key pages, architecture-diagram snapshot, the HTML and evidence checks.

### Phase 2: live playground (gated on nine isolation tests)
Order, each a commit point. **The playground UI (step 5) must not start until gates G1-G9 of LIVE_DEMO_ARCHITECTURE.md
section 11 all pass in CI:** G1 50-cycle reuse, G2 concurrent sessions, G3 dirty-set refusal, G4 filter correctness, G5 no
secrets, G6 closed catalogue, G7 Prometheus counter isolation, G8 breaker cleanup, G9 pool exhaustion.
1. **Gateway read-only additions** (ADR-0057, ADR-0058): admin filters (`stats?routes=`, `upstreams?ids=`); request record
   ring buffer and `GET /admin/api/requests/:id` (default off; at most 1,000 records and 15 minutes; ids and decisions
   only). Contracts in `admin-contract`, tests, mutations (a record containing a header, query string or address).
2. **Sandbox config generator and compose:** `scripts/gen-sandbox-config.ts` (12 lanes x 4 generations, manifests),
   `docker-compose.playground.yml`. Measure the stats heap and the `/metrics` scrape size of the generated config; reduce
   the pool if either is unreasonable.
3. **BFF core** (`apps/playground-api`, ADR-0056, ADR-0059): sessions, set lifecycle and the cleanup state machine, clean
   predicate, baselines, metric filter, quotas, pool health and capacity response, data handling per section 10.
4. **Isolation harness:** implement G1-G9 against the real gateway and mocks (plus unit versions with a fake clock), with
   their mutations. CI runs them on every change to the BFF, the generator or the admin filters.
5. **Only then** the UI: scenarios 1-5 with the "What just happened?" panel (states include `at capacity`, `demo restarting`,
   `session expired`), then live view and scenario 6.
6. Abuse tests, a measured capacity run (k6 against the sandbox) that sets the published concurrent-session limit, the
   privacy/quota/availability page, Playwright through all scenarios.
- New contract package `packages/playground-contract` (session, scenario run, SSE messages, pool state, capacity error).
- Mutations: see LIVE_DEMO_ARCHITECTURE.md section 11.

### Phase 3: developer experience (dashboard and docs)
- Dashboard: adopt shared design and components, add **System**, **Keys (read-only)**, **Configuration (read-only)**,
  **Guides**, a "Docs" link per screen, an onboarding empty state ("no traffic yet, run this curl").
- Gateway: additive read-only endpoints `GET /admin/api/system`, `/clients`, `/config`. Each response is an **explicit allowlist**
  (`z.strictObject`, fields mapped by hand), never an internal object with secrets removed. Tests seed known secrets (key
  plaintext and digest, admin token, Redis password) and assert none appears; mutation: add a digest field. No endpoint
  creates keys, edits routes or changes configuration.
- Docs: guides (Redis, replicas, Prometheus, API keys), integration examples.
- Tests: existing dashboard suites plus new screens; e2e extended; contract round-trip tests.

### Phase 4: ecosystem
OpenAPI generated from `admin-contract` (CI drift check) -> `packages/cli` (`validate`, `init`, `keygen`, `status`,
`routes`, `explain`) -> optional read-only `packages/mcp` (tools in DEVELOPER_INTEGRATIONS.md). Request-explorer (error
ring buffer) only after its own ADR.

Adjustment from the suggested order: Phase 0 and the **extraction of shared design/UI** are added before Phase 1 because
both the site and the playground depend on them. Phase 3's read-only endpoints are small and could be pulled forward if
the playground's explanation panel wants the System data.

## 3. Cross-cutting
- **Design tokens** are the single source; contrast tests already exist (`tokens.test.ts`) and move with the package.
- **CSP:** site uses the same no-inline policy; the SSE and API origins are the same origin.
- **Privacy:** no third-party scripts, no analytics by default. Any analytics is a separate approved decision.
- **Accessibility:** keyboard-complete playground, reduced motion, text alternatives for every chart.
- **Docs ownership:** Markdown lives in `docs/`; concept pages are derived from ADRs with the ADR linked at the top.

## 4. Risks
| Risk | Mitigation |
|---|---|
| Marketing claims outrun evidence | build-time check that every figure comes from a report file; "not measured" list |
| Playground abuse or cost | closed catalogue, quotas, kill switch, no egress, measured capacity, easy shutdown |
| Slot state leaks between visitors | quarantine + verification before re-lease, isolation tests, mutations |
| Static config limits scenario flexibility | accept; document; B (container per session) later behind the same BFF |
| Extraction of shared UI regresses the dashboard | do it first, no visual change, e2e + snapshots gate |
| Maintenance load for a small team | one stack (Vite/React), generated references, few new services (one BFF) |
| Hand-written tracing and young features shown as mature | label Experimental; keep them off the hero |

## 5. Decisions

**Decided (reviewer and owner):** Vite + React with real static prerendering validated by the HTML check; leased sets on a
shared sandbox, subject to the nine isolation gates; read-only dashboard additions; OpenAPI -> CLI -> optional read-only MCP;
Phase 0 gates launch; **Apache-2.0 with optional DCO (R1)**; **request records default off, on in the sandbox (R2)**;
**initial pool 12 x 4, published concurrency from measurement (R3)**; Available / Experimental / Planned labels (R4);
**GHCR versioned releases starting at `0.1.0` (R6)**; **no Redis scenario in playground v1 (R7)**; **no analytics by
default (R5)**; no fallback to shared state; bot protection deferred (quotas first); hosting after capacity measurement.

**Still open:** R8 prerender tool (the Phase 1 spike decides); R9 hosting provider and domain (decided after the capacity
measurement; the privacy page names third parties then); R10 final log-retention figure within the 72 h - 7 day range
(proposal: 7 days, 72 h when no incident); R11 whether Turnstile is ever added (needs a privacy review and its own ADR).

## 6. ADR proposals (none written; each is written at the start of the step that needs it)
| ADR | Subject (revised) | Needed before |
|---|---|---|
| 0056 | Playground isolation: disjoint id sets and manifests, exclusive lease token, clean predicate, **per-target recovery proof**, **cooling-clock event**, cleanup state machine, **pool operations (drain, restart, unavailable, restoration)**, pool exhaustion, metric scoping rule, **pool-size budgets and go/no-go (4d)** | Milestone 1 |
| 0057 | Request records: bounded in-memory ring buffer, fields, default off, admin read endpoint, **outcome-lifecycle coverage and the prototype's measured overhead; go/no-go and the headers-only fallback** | Milestone 0 (written when the prototype decision is made) |
| 0058 | Admin read additions: filters (with measured response sizes) and the allowlisted System, Keys, Configuration endpoints | Milestone 0 (filters) / Phase 3 (the rest) |
| 0059 | Playground data handling: four categories, retention, IP handling, no analytics | Milestone 2 |
| 0060 | License and contribution policy: Apache-2.0, optional DCO, SECURITY.md | Milestone 0 |
| 0061 | Public feature-label policy and evidence rules for site claims | Phase 1 |
| 0062 | Site stack and prerendering (after the spike) and the HTML/SEO acceptance check | Phase 1 |
| 0063 | Release process: SemVer from `0.1.0`, GHCR multi-arch, CHANGELOG | Milestone 0 |
| 0064 | Sandbox sizing result: the matrix, the chosen number of sets, the budgets as measured | after the matrix (Milestone 0) |

## 7. Milestones and the final Milestone 0 checklist
Sequence: **M0** (below) -> **M1** isolation core and the nine gates G1-G9 (no BFF service, no UI) -> **M2** BFF service,
operations tests O1-O4, data handling -> **M3** playground UI -> launch. The Phase 1 prerender spike runs in parallel with M0
(different files). A no-go at any gate stops the sequence and returns to you; nothing falls back silently.

### Milestone 0 checklist (each item: deliverable, measurable acceptance criterion, go/no-go)
| # | Deliverable | Acceptance criteria (all must hold) | Decision |
|---|---|---|---|
| **A** | **Legal and release basics** (Phase 0): `LICENSE` (Apache-2.0), CONTRIBUTING (optional DCO), CHANGELOG, SECURITY.md, `license` fields, ADR-0060, ADR-0063, pending tree committed by you | LICENSE text matches the canonical Apache-2.0 text (diff = 0, SPDX id in `package.json`); following CONTRIBUTING on a fresh clone reaches a green `pnpm check`; CHANGELOG has `0.1.0` in Keep-a-Changelog form; SECURITY.md names a reporting channel; `git status` clean | **GO** when all hold. If you want a different license, stop and tell me before anything is public |
| **B** | **Sandbox config generator** (`scripts/gen-sandbox-config.ts`) with manifests | for M in {1, 12, 24, 48}: config passes `parseConfig`; every set has exactly 5 routes, 2 upstreams, 4 targets, 1 client and a manifest; **no id appears in two sets** (test); health checks off on lane upstreams (test); deterministic output (same input -> byte-identical file) | GO when the tests pass |
| **C** | **Admin read filters** (`stats?routes=`, `upstreams?ids=`) with contract, ADR-0058, mutations | returns only requested ids; unknown id -> 400; > 16 ids -> 400; shapes validate against the existing schemas; unfiltered behaviour unchanged (existing tests untouched and green); mutations (filter ignored, unknown id accepted) caught; filtered `stats` for 5 lane routes <= 64 KiB and `upstreams` for 2 <= 16 KiB measured | GO when all hold |
| **D** | **Pool sizing matrix** (measurement script + report generated from raw files; section 4d) | all 4 configurations x 3 repeats x idle/loaded complete, raw files kept, every column of the matrix filled from raw data, hardware/versions/config hash recorded; budgets evaluated **by the report script** (not by hand) with the 20 % margin; the report states the verdict | **GO** = the largest passing M becomes the provisional pool (ADR-0064). **NO-GO at M = 12** = stop, no further playground work until you choose a re-plan |
| **E** | **Request-record feasibility prototype** (branch) and measurements (section 8a) | coverage tests for all rows of the table pass (200, cache hit, 404/405/400/401/429, retry with per-attempt targets, timeout, `CIRCUIT_OPEN`, client abort, coalesced); seeded-secret test finds no header, query, address or key value; ring <= 1 MiB at 1,000 records; retained <= 1 KiB per record; **K1 500 rps, 3 repeats, median: on-mode delta p50 <= 0.05 ms and p99 <= 0.20 ms; CPU delta <= 3 points**; off-mode indistinguishable from baseline (micro-benchmark within noise, one boolean check); change confined to the new module plus <= 3 existing files | **GO** = merge as ADR-0057 (default off). **NO-GO** = discard the prototype; the playground panel uses the headers-and-counters fallback; you are told which rows become "not reported" |
| **F** | **Prerender spike** (parallel, throwaway page) | generated HTML contains `<h1>`, description, canonical, OG tags and a benchmark table with JavaScript disabled; hydrates without a mismatch warning; the HTML check script exists and fails on a mutated page | **GO** = `vite-react-ssg` (or the custom script) for ADR-0062; **NO-GO** = the other option, same acceptance |
| **G** | **Gate confirmation** | the document set states that G1-G9 are written first against the isolation core and that BFF service and UI start only after they pass | **you confirm** the reading of the gate (LIVE_DEMO_ARCHITECTURE.md section 11) |
| **H** | Evidence hygiene | `pnpm check` green; mutation suite green with the new entries; matrix and prototype reports committed under `benchmarks/reports/` with environment and "single run" labels; STATE and SESSION_LOG updated | GO when all hold |
**Milestone 0 is complete only when A-H are GO.** Items D and E are the two that can change the design; the rest are
mechanical.
