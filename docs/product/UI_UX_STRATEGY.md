# PulseGate: UI/UX Strategy (revision 2)

Revision 2: the site is a *product story*, the dashboard an *engineering workspace*; the playground gets a persistent
"What just happened?" panel; the site must ship real HTML for SEO; dashboard additions are read-only with explicit
allowlists; feature labels follow the Available / Experimental / Planned policy (PRODUCT_DISCOVERY.md section 2).

One product, three surfaces that must feel like the same thing: the **website** (explains), the **playground**
(proves), the **dashboard** (operates). They share one design system, one vocabulary and one set of deep links.

```
Website ── Playground ── Docs ── Dashboard (self-hosted, your gateway) ── Self-host
   \_______________ same tokens, same components, same terms ______________/
```

## 1. Information architecture

Public (`pulsegate.dev` or equivalent, domain TBD):
```
/                      Home
/playground            Live Playground (6 scenarios + live view)
/docs                  Docs home
  /docs/quickstart     Docker in 5 minutes
  /docs/configuration  every option (generated from the Zod schema)
  /docs/concepts/{pipeline,rate-limiting,caching,retries,circuit-breakers,load-balancing,observability,security}
  /docs/guides/{redis,multiple-replicas,prometheus,api-keys}
  /docs/admin-api      read-only API reference (from admin-contract)
  /docs/integrations   CLI, OpenAPI, MCP (when they exist)
/performance           benchmark reports, methodology, caveats
/architecture          the interactive diagram (also embedded on Home)
/changelog  /roadmap   honest status: built / planned
GitHub, License
```
Operator (self-hosted at `/admin/ui/`, bearer token, **not** part of the public site):
```
Overview · Routes · Upstreams · Cache · Rate limits · (new) Keys · (new) Configuration · (new) System · (new) Guides
```

## 2. Navigation models
- **Site top bar:** logo, Product (Features, Architecture, Performance), Playground, Docs, GitHub (with star count only
  if fetched at build time, never client-side tracking), primary button "Try the playground". Footer: docs index,
  ADRs, license, status.
- **Playground:** left rail = scenarios (1-6), centre = request builder and result, right = "what the gateway did"
  (headers, timeline, counters). A persistent top strip shows the session state and a Reset button.
- **Dashboard:** keep the existing left navigation and screen-per-URL model (`/admin/ui/<screen>`, History API).
  Add groups: *Observe* (Overview, Routes, Upstreams, Cache, Rate limits), *Configure* (Keys, Configuration; read-only),
  *Operate* (System, Guides). Every screen has a "Docs" link to the matching concept page.

## 3. Landing page, section by section

1. **Hero.** Headline (draft): "Make your upstream APIs reliable." Sub: "A small self-hosted gateway with rate
   limiting, caching, retries and circuit breakers, and a dashboard that shows exactly what it did." CTAs: Try the
   playground / Quickstart (GitHub as tertiary link). Visual: a real, **non-simulated** mini-trace is not possible on a
   static page, so use a static annotated request-flow diagram of the pipeline; the live version is one click away.
2. **Problem.** Four concrete scenarios, each a 2-line story and a tiny diagram: the retry storm (a slow upstream
   gets 3x load), the cache stampede (151 calls per refill, measured), the double-spending limiter across two
   instances, the POST that was retried. No generic marketing copy.
3. **Solution.** `Clients -> PulseGate -> Upstreams`, with the six pipeline stages along the path, each hoverable
   (links to its concept page and ADR).
4. **Features.** Ten capabilities as rows, not cards: problem / what PulseGate does / what you get / a 5-10 line config
   or header example. Only implemented items; items marked Experimental carry a visible tag.
5. **Architecture.** Interactive diagram (section 6 of the roadmap) showing gateway, three listeners, Redis,
   cache, upstream pools with targets, admin API, dashboard, Prometheus, and which package implements each.
   Optional components (Redis, tracing) are drawn dashed and labelled optional. Nothing planned appears.
6. **Performance.** Environment table first, then 4 charts drawn from the committed JSON reports at build time
   (overhead vs direct, cache path, dedup before/after, leasing calls). Every chart caption states "local, one run".
   A "What we have not measured" list. Link to raw methodology (ADR-0046).
7. **Developer experience.** Three tabs: Docker, local dev, config; copy buttons; real commands from the README.
8. **Final CTA.** Playground, quickstart, GitHub.

Copy rules: no superlatives, no unmeasured numbers, every claim links to an ADR or a report.

### 3a. Static HTML and SEO requirements (acceptance criteria, not nice-to-haves)
- Every marketing, docs, architecture and performance page is **prerendered to HTML at build time** (no client-only
  content). The performance numbers are HTML tables (charts are progressive enhancement over the same data).
- Each page has a unique `<title>`, description, canonical URL, Open Graph tags, one `<h1>`; the site ships `sitemap.xml`,
  `robots.txt` and JSON-LD (`SoftwareApplication`). Docs navigation and code samples are in the HTML.
- A build check (`pnpm site:check-html`) fetches the generated files and asserts, with JavaScript disabled, that the
  headline, the feature list with labels, the benchmark tables and the quickstart commands are present; it fails if a page
  has no `<h1>`, an empty body or a missing description. A mutation entry removes one section from the prerender and
  requires the check to fail.
- The playground route is prerendered as an explanatory shell (what it is, its limits and privacy text) and hydrates the
  interactive app; the interactive part is not indexed content.

## 4. Playground user journey
Land -> read one-sentence intro and "this is a real gateway, controlled mock upstreams" notice -> session starts
automatically (anonymous, 15 min) -> pick a scenario -> run it with one click -> see the response **and** the
explanation panel (headers decoded, stage that decided, timings) -> optionally open "Live view" (metrics for the
session only) -> "Run this yourself" shows the equivalent curl and the config snippet -> end CTA: quickstart.

**Layout (reference: the split request/response workbench in the supplied Zudoku-style screenshot).** Left column: scenario
rail and the request builder (only the parameters a scenario allows, each as a labelled control, with the equivalent
`curl`). Right column: the response (status, size, time, selected headers). Below or beside it, a **persistent "What just
happened?" panel** that answers, for every request: which route matched, whether authentication succeeded, whether it was
rate-limited, whether the cache was checked, whether the gateway called the upstream (and which one), whether retries
happened, and what the client received. Each row shows its value, its evidence source (gateway record, header, or
independent mock counter) and an explanation link to the concept page. Rows the gateway did not report are shown as "not
reported", never inferred. The panel keeps the last 20 requests so two requests can be compared (MISS then HIT).

Scenarios (details in LIVE_DEMO_ARCHITECTURE.md): 1 routing, 2 cache (MISS then HIT, upstream call count), 3 rate
limiting (burst of N, 429 + headers), 4 retries (attempts shown), 5 circuit breaker (open, reject, recover),
6 live observability. States for every panel: idle, loading, success, error, empty, stale (>10 s since last data, with
age shown), `at capacity` (503 from the BFF with a retry time; the page offers the quickstart instead and never shows data
from a shared or another visitor's set), `demo restarting` and `session expired`.

## 5. Dashboard page structure
Existing screens are reused as they are (Overview, Routes, Upstreams, Cache, Rate limits; targets table added).
Gaps and proposals, ordered:

| Page | Status | Purpose | Data / contract | Notes |
|---|---|---|---|---|
| Overview, Routes, Upstreams, Cache, Rate limits | **exists** | observe | `/admin/api/*` | polish only (design-system alignment) |
| System | new | version, uptime, listeners, Redis health, readiness, limits, tracing on/off | new read-only `GET /admin/api/system` (additive, Zod contract) | no secrets; host:port only |
| Keys | new, read-only | which clients exist, key ids, expiry, disabled flag | new `GET /admin/api/clients` returning ids and metadata **never digests** | creation stays `pnpm keygen`; UI shows the command |
| Configuration | new, read-only | the effective resolved config with defaults, per-section | new `GET /admin/api/config` (secrets removed) | "validate" lives in the CLI, not the UI |
| Guides | new, static | onboarding checklist, curl snippets prefilled with this gateway's routes | none (static + routes) | |
| Request explorer | later | recent errors | needs a bounded in-memory event ring buffer | only after an ADR; not in Phase 1-3 |

**Security rules for every new endpoint (non-negotiable):** read-only (GET only); the response is built from an **explicit
allowlist schema** (`z.strictObject` with each field listed and mapped by hand), never by serialising an internal object and
deleting secrets afterwards; never returns API-key plaintext or digests, the admin token, Redis URL or password, or
anything from environment variables; tests seed known secret values and assert they appear nowhere in the serialised
response; mutation entries re-add a digest field and require a red suite. Keys shows only client id, key id, expiry and
disabled flag. Configuration shows an allowlisted, resolved subset (routes, upstreams without credentials, limits, cache
and breaker settings, feature flags); it cannot be edited. No endpoint creates keys, edits routes or changes configuration.

Each page specifies: loading skeleton (exists), error state with retry, empty state with the next step, stale badge
(exists via `usePoll`), 401 returns to the token gate. Security: bearer token only, strict CSP unchanged, no write
endpoints in this plan.

## 6. Design system direction

**Three references, three jobs.** (1) Landing: the light Vercel hero with hairline grid and the request/response *speech
bubble* motif suggests a conversation; we adapt the idea, not the artwork: a client request and the gateway's reply drawn as
an annotated exchange with the pipeline stages underneath. (2) Playground: the split request/response modal (method and
path bar, collapsible Query/Headers/Body, response with status, size, time and a header table). (3) Dashboard: the Konnect
overview, a dark navigation rail with a light content area, KPI strip, restrained cards; the existing dashboard already
shares that structure.

**Site vs dashboard feel.** The site tells a product story: generous spacing, large type, few elements per viewport,
prose and diagrams. The dashboard is an engineering workspace: dense, mono numerics, tables first, persistent navigation,
fast scanning. They share tokens, components, terminology and deep links, not density.

Reference reading of the four supplied screenshots: Vercel (confident type, one strong hero visual, grid hairlines),
Konnect (dark nav rail + light content, restrained charts, KPI rows), apiHub (dense request/response workbench with
history), MaterialMe (soft surfaces, generous radius, code blocks as the visual anchor). We take: Konnect's
rail-plus-light-content structure for the dashboard, apiHub's request/response density for the playground, Vercel's
type and hairline discipline for the site, MaterialMe's calm code blocks for docs. We do not copy gradients or
glass.

- **Tokens:** reuse `apps/dashboard/src/design/tokens.css` (cool greys, one blue, semantic status colours, colour-blind
  safe series palette, tested for contrast). Extract it into a shared package (`packages/design`) so site and dashboard
  import the same file. Add a type scale (Inter or system UI plus a mono for code), spacing scale, radius 6/10 px, one
  shadow level, motion durations <= 200 ms, honour `prefers-reduced-motion`.
- **Theme:** light first. Dark mode is a token swap added after launch; code blocks and the hero hairline grid may be
  dark in light theme.
- **Components (shared):** Button, Badge (text + shape, never colour alone), Kpi, Card (sparingly), Table, Tabs,
  CodeBlock with copy, Callout, StatusDot, TimeSeriesChart (exists), Sparkline (exists), RequestTimeline (new),
  PipelineDiagram (new), HeaderList (new).
- **Charts:** only from measured data. No decorative charts anywhere.
- **Accessibility:** WCAG AA, keyboard-complete playground, charts have table alternatives (exists: ChartTable).
- **Responsive:** site and docs fully responsive; playground stacks to a single column (scenarios as a select);
  dashboard usable at tablet width, phone width read-only acceptable.
- **Avoid:** fake terminal animations, invented time series, more than one gradient (none planned), card walls.
