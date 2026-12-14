# ADR-0071: Reject encoded separators and empty first segments after stripPrefix

- **Status:** Accepted
- **Date:** 2026-12-14
- **Amends:** ADR-0019 (restricts raw-path forwarding: encoded separators are refused; CLAUDE.md invariant updated); refines ADR-0019 step 3 and the `/api/orders//a%2Fb/` table row (superseded by this ADR)

## Context
QA found that with `stripPrefix: true`, `/c/%2E%2E%2Fx` was forwarded as `/%2E%2E%2Fx`, which an upstream that
decodes `%2F` reads as `/../x`, and `/c//x` was forwarded as `//x`, which some upstreams treat as an authority.

## Decision
1. Any raw path containing a percent-encoded `/` or `\` (`%2F`, `%2f`, `%5C`, `%5c`) is rejected with 400
   `BAD_REQUEST` before route matching, with or without `stripPrefix`. The query is unaffected. Other encodings
   (`%20`, `%C3%A9`, `%2B`) still pass byte-for-byte.
2. Duplicate slashes stay allowed and are preserved (ADR-0019 step 7, existing tests), with one exception: when
   `stripPrefix` leaves a forwarded path starting with `//`, the request is rejected with 400 `BAD_REQUEST`.
   `/c/x//` is still forwarded as `/x//`.

## Consequences
- Users whose upstream IDs legitimately contain `%2F` (e.g. `/files/a%2Fb`) now get 400. Accepted: it is unsafe to distinguish them.
- Tests: routing.test.ts, proxy.test.ts; mutations `encoded-separator-allowed`, `strip-prefix-empty-segment-allowed`.
- Unrelated small CLI fixes shipped alongside (amend ADR-0067): `pulsegate explain` is case-insensitive and `pulsegate validate` reports a missing file as "file not found"; mutations `cli-explain-case-sensitive`, `cli-validate-missing-file`.
