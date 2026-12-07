# ADR-0066: Generated OpenAPI document for the admin API

- **Status:** Accepted (implemented)
- **Date:** 2026-12-07

`scripts/gen-openapi.ts` writes `docs/openapi/admin.openapi.json` (OpenAPI 3.1) from `@pulsegate/admin-contract`.
A test and the CI step `pnpm openapi:check` fail when it drifts. The gateway does not serve the document.
