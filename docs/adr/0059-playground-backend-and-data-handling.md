# ADR-0059: Playground backend, UI and data handling

- **Status:** Accepted (implemented, runnable locally; not deployed)
- **Date:** 2026-12-07
- **Source:** `docs/product/LIVE_DEMO_ARCHITECTURE.md` sections 4c, 5, 6, 10 (adopted).

## Decision
- `apps/playground-api` (Fastify) over `packages/playground-core`: `GET /api/pool`, `POST|DELETE /api/session`,
  `POST /api/session/run`, `GET /api/session/view`. Bodies capped at 1 KiB; only the closed catalogue is accepted.
- Quotas: 60 gateway requests/min and 3 runs in flight per session, 5 sessions/hour per address (HMAC, in-memory salt
  rotated daily), 150 requests/s overall, `PLAYGROUND_DISABLED` kill switch. Sessions: 15 min, 5 min idle.
- No request logging, no client address stored or logged, no analytics. Session state is memory only.
- The backend also serves the prerendered site (only the files read at start). The UI is a script on `/playground/` only.
- Local stack: `docker-compose.playground.yml` with an internal sandbox network, published on 127.0.0.1.

## Deviations from the design
- The UI **polls** the view every 2 s instead of Server-Sent Events: one less long-lived resource; a restart or expiry
  reaches the visitor on the next poll. The drain deadline of 20 minutes is not implemented: shutdown ends sessions at once.
- No Caddy; a public deployment must put TLS and `TRUST_PROXY` in front.
- Not built: pool metrics and alerts, automatic nightly replenishment, O3 timing measurement, capacity run.
