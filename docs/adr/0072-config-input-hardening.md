# ADR-0072: Configuration input hardening

Status: Accepted (implemented)

## Context

QA found four minor defects: `${VAR}` accepted as an upstream host (failing later as a 502), a YAML alias bomb escaping the loader as an uncaught `ReferenceError`, no size cap on config files, and wrong JSON-RPC error codes in the MCP server.

## Decision

1. **No interpolation.** The configuration never interpolated environment variables (secrets come from env, structure from files). An upstream `baseUrl` or `targets` entry whose host contains a character outside `A-Za-z0-9._:-` (IPv6 brackets aside), or any `$`, `{` or `}`, is rejected: "environment variables are not interpolated in the configuration; write the real host". No docs sentence promised interpolation, so none changed.
2. **Parse failures.** Every YAML parse or conversion failure (including `Excessive alias count`) is wrapped into `ConfigError`; `apps/gateway/src/main.ts` already prints it and exits 1.
3. **Size cap.** Routes and clients files over 5 MiB (`MAX_CONFIG_FILE_BYTES`) are refused from `stat` size before reading, with a message naming the limit. Loaders accept an injectable reader for tests.
4. **MCP JSON-RPC codes.** Unparseable JSON: -32700, id null. Non-object or batch array: -32600, id null. Invalid request shape: -32600, with the id only if it is a string or number. Non-object `params`: -32602 with the request id.

## Consequences

Configs that previously loaded with a bogus host or a file over 5 MiB now fail at startup. Mutations: `config-host-placeholder-allowed`, `config-parse-error-escapes`, `config-file-size-uncapped`.
