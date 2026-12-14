# ADR-0070: Drop client forwarding-identity headers; refuse plaintext admin tokens; warn on untrusted proxy setup

- **Status:** Accepted
- **Date:** 2026-12-14
- **Source:** security review. Amends the ADR-0021 request table (the "Other end-to-end headers pass through" row).

## Decision
- The gateway never forwards client-supplied `Forwarded` (RFC 7239), `X-Real-IP`, `X-Original-URL`, `X-Rewrite-URL` or any
  `X-Forwarded-*` header. It sets only its own `X-Forwarded-For`, `-Proto` and (route opt-in) `-Host`, per ADR-0021 and
  `server.trustedProxies`. Guarded by unit tests and mutations `forwarded-prefix-passthrough`, `real-ip-passthrough`.
- The CLI admin client refuses `http:` unless the host is loopback (`127.0.0.1`, `::1`, `localhost`). Override with
  `PULSEGATE_ALLOW_INSECURE_ADMIN=1`. The error never contains the token. Mutation `cli-token-over-plain-http`.
- `apps/playground-api` logs a startup warning (no failure) when `TRUST_PROXY` is unset and `HOST` is not loopback.

## Consequences
Upstreams that relied on client-sent `X-Real-IP` or `Forwarded` must read `X-Forwarded-For`. Remote admin access needs https.


## Detail
Dropped from client requests: `forwarded`, `x-real-ip`, `x-original-url`, `x-rewrite-url` and every `x-forwarded-*` (including `-port`, `-prefix`, `-server`). The gateway then sets only its own `X-Forwarded-For`, `X-Forwarded-Proto` and, when the route opts in, `X-Forwarded-Host`. This supersedes the ADR-0021 "other end-to-end headers pass through" row for these names. The CLI knob `PULSEGATE_ALLOW_INSECURE_ADMIN=1` permits plain `http:` to a non-loopback admin host.
