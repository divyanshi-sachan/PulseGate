# ADR-0067: CLI and read-only MCP server

- **Status:** Accepted (implemented; neither is published)
- **Date:** 2026-12-07
- **Source:** `docs/product/DEVELOPER_INTEGRATIONS.md`.

## Decision
- `packages/cli` (`pulsegate`): validate, init (never overwrites), keygen, status, routes, explain. The admin token
  comes from `PULSEGATE_ADMIN_TOKEN` only.
- `packages/mcp` (`pulsegate-mcp`): nine read-only tools over stdio. No `explain_request` (ADR-0057).
- The JSON-RPC subset (initialize, ping, tools/list, tools/call) is hand-written instead of adding the MCP SDK.
- `validate_config` takes text only, not a path (deviation), so no tool can read a file.

## Not verified
The server was exercised by tests, not connected to a real MCP client.
