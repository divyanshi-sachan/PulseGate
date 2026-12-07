# ADR-0057: No request records; the playground panel uses headers and counters

- **Status:** Accepted
- **Date:** 2026-12-07
- **Source:** Milestone 0 item E; `benchmarks/reports/request-record-prototype-report.md` (single local run).

## Context
The prototype (bounded in-memory ring plus `GET /admin/api/requests/:id`) passed every fixed criterion except added p99
(+0.582 ms against 0.20 ms, with the off-mode runs alone spread over 2.48-3.31 ms).

## Decision
The owner chose the fallback: the prototype is discarded and not merged. The "What just happened?" panel reads response
headers, per-set admin counters and the mock upstream's own call counter. A row that none of these can answer reads
"not reported by the gateway" and is never inferred. The `explain_request` MCP tool is not built.

## Consequences
No new hot-path work and no new data category. Per-attempt targets and the rate-limit decision snapshot of one request
are only visible where headers carry them. Revisiting needs a new ADR and a lower-noise measurement.
