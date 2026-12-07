# PulseGate: Developer Integrations (MCP, CLI, OpenAPI), revision 2

Approved order: OpenAPI -> CLI -> optional read-only MCP. Revision 2 adds the allowlist rule for every new endpoint and ties
`explain_request` to the proposed request record (decision R2), which does not exist yet.

## 1. Where we start
- Admin API: five read-only GET endpoints behind a bearer token, typed by Zod (`packages/admin-contract`). No OpenAPI
  document exists. Zod 4 can emit JSON Schema, so an OpenAPI 3.1 document can be **generated from the same contracts**.
- CLI: only `pnpm keygen` (and repo scripts). No installable CLI. A config validator exists as a library
  (`parseConfig`, `loadConfigFile` in `packages/config`) with good error paths.
- Config is static YAML; there is no runtime write API. Key creation is offline. So "management" tools would either
  edit files or need new backend, neither of which exists.

## 2. Candidate workflows, mapped to what is possible today

| Workflow | Possible with existing data? | How |
|---|---|---|
| Inspect routes / upstreams / targets | yes | `/admin/api/routes`, `/upstreams` |
| Upstream and breaker health | yes | `/upstreams` (state, targets, series) |
| Read metrics, cache stats, rate-limit config | yes | `/stats`, `/cache`, `/rate-limits` |
| Gateway health summary | yes | computed client-side from the above |
| Validate a config before applying | **yes, offline** | `parseConfig` on a YAML file; no gateway needed |
| Generate route configuration | yes, offline | templates + validation, output is text |
| Explain why a request failed | partly | needs the request's error code and request ID; error codes are documented (ADR-0018); recent-error history does **not** exist (no event log) |
| Diagnose recent gateway errors | no | needs a bounded in-memory error ring buffer (new backend, ADR first) |
| Apply configuration | no | no runtime config API; applying = edit file + restart |

## 3. Options

| | Value | Effort | Security | Fits existing API | Maintenance | Release |
|---|---|---|---|---|---|---|
| **A. MCP, read-only inspection** | high for AI-assisted debugging: "why is orders-service degraded?" | S-M (a thin server over 5 GETs) | low if read-only and server-side token, but tool output goes to a model: must redact | yes | follows contract changes automatically if built on `admin-contract` | after CLI/OpenAPI, Phase 4 |
| **B. MCP with config tools** | medium | L | high risk: needs write API that does not exist | no (needs new backend) | high | not planned |
| **C. CLI** (`pulsegate validate\|init\|keygen\|status\|explain-error`) | high for everyone; also the base for MCP | M | local file operations, token via env only | yes (reuses config package and admin API) | moderate | Phase 3 |
| **D. OpenAPI for the admin API** | medium: docs, client generation, MCP bridging | S (generate from Zod) | none | yes | low if generated in CI | Phase 3 |
| **E. Combination: CLI + OpenAPI + docs, then read-only MCP** | highest | staged | staged | yes | shared code | **recommended** |

## 4. Recommendation
Adopt **E in this order**: (1) docs and OpenAPI generated from `admin-contract` (checked in CI so they cannot drift);
(2) a small `pulsegate` CLI package: `validate <config>`, `init` (scaffold config and clients), `keygen`,
`status` (reads the admin API), `routes`, `explain <ERROR_CODE>` (from the error registry in `packages/shared`);
(3) a **read-only MCP server** built on the CLI's API client, shipped as an optional package, not part of the gateway
image. MCP is justified only because steps 1-2 give it real, safe tools; it is not a marketing item and can be dropped
without losing anything else.

## 5. Proposed MCP tools (all read-only, Phase 4)
| Tool | Backed by | Notes |
|---|---|---|
| `list_routes` | `/routes` | config only |
| `list_upstreams` | `/upstreams` | targets, breaker state |
| `get_gateway_health` | `/upstreams`, `/rate-limits` | derived summary; says which numbers are per instance |
| `get_route_stats(route, window)` | `/stats` | percentile labels preserved |
| `get_cache_stats` | `/cache` | |
| `get_rate_limit_config(route)` | `/rate-limits` | |
| `explain_error_code(code)` | error registry (offline) | no gateway needed |
| `validate_config(path or text)` | `parseConfig` (offline) | returns issues with paths |
| `generate_route_config(params)` | templates + validation (offline) | returns text; **does not write files** |

Not offered: any request-sending tool, any write, anything that returns keys, digests or the admin token, any "apply".
A later, separate decision could add a file-writing "propose change" tool that produces a diff for human review.

## 6. Security requirements and how they are met
- Read-only by construction: the server only has GET calls to five endpoints and offline helpers.
- Token: supplied via environment to the MCP process, never passed through tool arguments, never echoed; outputs are
  allowlisted by the contract schemas (the admin API already contains no secrets).
- No arbitrary upstream requests: no HTTP-sending tool; the only network target is the configured admin URL.
- Destructive operations: none exist. If a write tool is ever added, it needs its own ADR, an explicit authorisation
  flag and a dry-run default.
- Untrusted text: tool outputs include config strings (route ids, URLs) that originate from the operator; the MCP
  README states that outputs are data, not instructions.

## 7. API additions this would need (small, additive, all read-only, all allowlisted)
`GET /admin/api/system`, `/clients` and `/config` are shared with the dashboard plan (UI_UX_STRATEGY section 5). Each
response is a hand-mapped `z.strictObject` allowlist, **not** an internal object with secrets stripped. Tests seed known
secrets (key plaintext and digest, admin token, a Redis password) and assert none appears in any response, in the OpenAPI
document, in CLI output or in MCP tool output; mutations re-add a digest field. No endpoint creates keys, edits routes or
changes configuration, and none is planned in this phase. `GET /admin/api/openapi.json` is optional (serve the generated
document). `GET /admin/api/requests/:id` (the request record) is a separate decision (R2) and, if approved, adds the MCP
tool `explain_request(requestId)` (read-only: route, auth result, rate-limit decision, cache status, upstream, attempts,
response status), which is also what the playground's "What just happened?" panel reads. Request records are memory-only, age-capped at 15
minutes and bounded to 1,000 entries; they hold ids and decisions only (never paths, queries, headers, bodies, addresses
or keys), are off by default outside the sandbox, and are a different category from logs (LIVE_DEMO_ARCHITECTURE.md section 10).
