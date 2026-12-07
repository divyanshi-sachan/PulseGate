# ADR-0056: Playground isolation core and the nine gates

- **Status:** Accepted (implemented, Milestone 1)
- **Date:** 2026-12-07
- **Source:** `docs/product/LIVE_DEMO_ARCHITECTURE.md` sections 4-5b and 11, which this ADR adopts as the design.

## Decision
`packages/playground-core` holds the isolation logic as a library: manifests, closed scenario catalogue, lease pool,
cleanup state machine, clean predicate and metric scoping. It talks to the sandbox only through `SandboxPort`
(`HttpSandbox` in production). Time and ids are injected. Gates G1-G9 are `packages/playground-core/test/gates.test.ts`,
run against the real gateway and mock upstreams in-process with a fake clock, each with a mutation entry.

Choices the design left open:
- One cleanup scrubs the multi-target upstream until every replica has attributed success evidence; the single-target
  upstream only when its breaker or target was not clean.
- Pool-size budgets and the go/no-go rule are those of ADR-0064.
- A gateway restart is detected by the admin `instance.id` or by a counter decreasing; every lease ends.

## Not covered
No real-clock or Docker run of G1 (the nightly job of the design), and operations tests O1-O4 are Milestone 2.
