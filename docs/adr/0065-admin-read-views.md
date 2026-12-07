# ADR-0065: Read-only System, Keys and Configuration views

- **Status:** Accepted (implemented)
- **Date:** 2026-12-07
- **Source:** `docs/product/UI_UX_STRATEGY.md` section 5. Extends ADR-0058.

## Decision
`GET /admin/api/system`, `/clients` and `/config`, each a `z.strictObject` contract whose fields are mapped by hand.
- Keys: client id, enabled, key id, expiry. No digest, name or key material.
- Config: server proxy settings, limiter, cache, tracing on/off and ratio, upstreams and routes. The tracing collector
  endpoint and `REDIS_URL` are never included; System shows the Redis host:port only.
- The dashboard adds Keys, Configuration, System and Guides screens. Nothing creates, edits or resets anything.

## Not done
Per-screen links point at repository documents (no hosted docs site), and navigation is not grouped.
