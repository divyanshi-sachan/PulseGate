# ADR-0058: Admin read filters (`stats?routes=`, `upstreams?ids=`)

- **Status:** Accepted (implemented, Milestone 0 item C)
- **Date:** 2026-11-03
- **Source:** `docs/product/LIVE_DEMO_ARCHITECTURE.md` sections 4d and 8; `docs/product/UI_IMPLEMENTATION_ROADMAP.md` section 7.
- **Scope:** the two **read-only filters** only. The System, Keys and Configuration endpoints (allowlisted, read-only) are
  **Phase 3** and will extend this ADR or get their own; nothing here adds an endpoint that creates, edits or resets anything.

## Context
The playground's BFF needs the stats and breaker state of **one leased set** (5 routes, 2 upstreams) out of up to 48 sets.
Without a filter the whole window is returned: measured below, 691 KB for `stats` and 173 KB for `upstreams` at 48 sets,
polled every 2 s while a live view is open. Filtering also removes other visitors' series from the BFF's inputs.

## Decision
- `GET /admin/api/stats?routes=a,b` returns `routes[]` for exactly the named routes; `GET /admin/api/upstreams?ids=a,b`
  returns `upstreams[]` for exactly the named upstreams. Shapes, schemas and the bearer-token rule are unchanged.
- **Without the parameter the answer is exactly as before** (existing tests are untouched and green). Other query
  parameters are ignored, as before (`?ids=` on `stats`, `?routes=` on `upstreams` do nothing).
- **Every malformed filter is a `400 BAD_REQUEST` in the normalized error shape, never a silent fallback to the unfiltered
  body:** parameter given twice; empty value; an empty segment (`a,,b`, trailing comma); **more than 16 ids**; a
  **duplicate id (rejected, not collapsed**: a caller that sends a duplicate has a bug worth surfacing, and rejecting keeps
  the BFF's behaviour deterministic); an id that is not configured. Error messages never echo the submitted ids.
- Results are in **configuration order**, whatever order was requested.
- **`total` is kept and is gateway-wide.** In a filtered `stats` response `total` is still the series of *all* routes, not
  the sum of the filtered ones (the schema requires it and a re-aggregation would be a new computation). A consumer that
  needs per-route isolation (the playground BFF) **must ignore `total`**; the BFF contract tests assert it never forwards it.
- Implementation: `apps/gateway/src/admin/id-filter.ts` (`parseIdFilter`, `MAX_FILTER_IDS = 16`), used by the two handlers;
  the admin error handler now passes typed `GatewayError`s through with their status (previously every handler error became a
  500; no existing route threw one).
- No change to `packages/admin-contract`: query strings are not part of the response contracts.

## Measured sizes (synthetic 48-set config built in the test: 240 routes, 96 upstreams, 4 targets per set)
`scripts/gen-sandbox-config.ts` was not available yet, so `apps/gateway/test/admin-filters.test.ts` builds the same shape
itself. One run, Apple M5, 40 requests on each of the 5 routes of one set so the series are not all zeros; sizes are the
JSON body bytes.

| Response | Unfiltered | Filtered | Budget |
|---|---|---|---|
| `stats` (5 routes of one set) | 691,105 B (675 KiB) | **17,922 B (17.5 KiB)** | <= 64 KiB |
| `upstreams` (2 ids of one set) | 172,694 B (169 KiB) | **4,046 B (4.0 KiB)** | <= 16 KiB |

The test asserts both budgets and that each filtered body is under a tenth of the unfiltered one. Response times are part of
the pool-size matrix (Milestone 0 item D), not measured here.

## Verified
16 tests in `admin-filters.test.ts` (unfiltered unchanged and other parameters ignored; exact selection and order for both
endpoints; 16 ids accepted and 17 rejected; 10 malformed shapes each answer 400 with the normalized body, no `series` leaked
and no id echoed; the token is still required on filtered requests; the size budgets). 5 mutations, all caught: filter
ignored, unknown id accepted, limit not enforced, duplicates accepted, empty value falling back to the unfiltered body. (One
mutation attempt on the empty-value check first survived because the empty-segment check also rejects `""`; it now removes the
whole line.)

## Consequences
- The BFF polls only filtered endpoints; a BFF unit test must assert it never calls the unfiltered ones (LIVE_DEMO 4d).
- The unfiltered endpoints remain available to the dashboard.

## Addition (2026-12-07): `buckets=`
Both filtered endpoints accept `buckets=0..30`, the number of newest 10 s buckets per series (default all). Window totals
always cover the whole window. Reason: about 52 KiB per route made one session's poll 260 KiB (ADR-0064). Anything else
is a 400. The dashboard does not send it.
