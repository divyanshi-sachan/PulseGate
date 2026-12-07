# ADR-0052: Fault-recovery suite behind Toxiproxy

- **Status:** Accepted (implemented; T6 follows with token leasing, ADR-0053)
- **Date:** 2026-10-31
- **Source:** the 2026-10-31 audit (no network-level fault injection) and `docs/plans/portfolio-improvements.md` §3.
- **Related:** ADR-0044 (Docker fault scenarios F1-F6, which use the mock's own `_delay`/`_reset` faults), ADR-0051.

## Context
F1-F6 inject faults from inside the upstream (the mock delays, resets or returns 5xx). That cannot show what the gateway
does when the *network* between it and a dependency misbehaves, or when **Redis** stops answering. Toxiproxy sits on the
TCP path and can add latency, reset connections or blackhole them, per proxy, while the suite is running.

## Decision
- **Stack (`docker-compose.faults.yml`, standalone):** Toxiproxy pinned by image digest, three replicas of one upstream
  (`orders-service`), a single-target `payments-service`, Redis with a password, and two gateways sharing that Redis:
  `gateway-closed` (`redisFailurePolicy: closed`, :8080) and `gateway-open` (`open`, :8081). Every upstream and the Redis
  connection pass through Toxiproxy (`config/toxiproxy.faults.json`). All ports are published on `127.0.0.1` only, the
  operations listener of the two test gateways is bound to `0.0.0.0` inside the container for that reason (it is not
  published anywhere else), and the token and password are local-only values in the file.
- **Driver (`tests/faults/*.faults.ts`, `vitest.faults.config.ts`):** files are named `*.faults.ts`, so the default
  globs never match them (like `*.real.ts`); `pnpm test:faults` runs `scripts/faults.sh`, which starts a fresh stack and
  **tears it down on every exit path**. Each scenario starts with `settle()` (all toxics removed, every target healthy,
  breakers closed, Redis ready and not degraded on both gateways). The driver talks to the Toxiproxy HTTP API directly.
- **What is claimed:** Toxiproxy cannot model IP-level packet loss, so the suite speaks of *connection resets and
  blackholes*, never of "packet loss".
- **Measurement:** the driver polls at a fixed 50 ms cadence and uses its own monotonic clock. Gates are on correctness
  or on generous recovery bounds (10-30 s); **the recovery times are recorded as measured**
  (`benchmarks/reports/raw/faults-<run>.json`, git-ignored) and are not gated.

| ID | Fault | Gates |
|---|---|---|
| T1 | `latency` 800 ms on 1 of 3 replicas (attempt timeout 200 ms) | ejected within 10 s; re-admitted within 15 s after the toxic is removed; no client errors once ejected; the slow replica serves nothing while ejected; both others serve |
| T2 | `reset_peer` on 1 of 3 replicas | same as T1 |
| T3 | `timeout` (blackhole) on the single-target `payments-service` | breaker opens within 15 s; an open breaker answers 503 `CIRCUIT_OPEN` with `Retry-After` in under 200 ms; the `orders` route has no errors at all during the scenario; the breaker closes within 30 s of clearing |
| T4 | Redis blackhole, `closed` | 503 `RATE_LIMITER_UNAVAILABLE` in under 1.5 s (the command timeout is 350 ms); `/ready` turns 503; requests and `/ready` recover within 30 s of clearing |
| T5 | Redis blackhole, `open` | requests keep returning 200 with `X-RateLimit-Mode: degraded`; `/ready` stays 200 with `rateLimit: degraded`; non-degraded decisions return within 30 s of clearing |

## Verified (one local run, Apple M5, Docker Desktop 29.6.1; a single run, not a baseline)
All five scenarios passed. Measured, as recorded in the raw file:

| | measured |
|---|---|
| T1 time to ejection / to re-admission | 384 ms / 774 ms; 0 client errors in 309 requests |
| T2 time to ejection / to re-admission | 108 ms / 821 ms; 0 client errors in 297 requests |
| T3 time to breaker open / closed after clearing | 331 ms / 2,040 ms; fail-fast answer in 4.0 ms with `Retry-After: 2`; 20 `CIRCUIT_OPEN` responses; 0 errors on `orders` |
| T4 first rejection / `/ready` 503 / first 200 after clearing / ready after clearing | 359 ms / 356 ms / 117 ms / 2 ms |
| T5 first response (degraded) / non-degraded after clearing | 361 ms (200, `degraded`) / 125 ms |

- The retries (`maxAttempts: 3`) mask the faulty replica from clients: **0 client errors in T1 and T2** is the expected
  result of passive ejection plus retries plus the 200 ms attempt timeout, and is not a claim about unretried requests.
- **A negative control:** with passive ejection set to 100,000 failures and the active check removed, T1 and T2 fail at
  "ejected within the bound" (nothing ejects the replica). The gates can fail.
- The T4 and T5 recovery times are short because ioredis reconnects quickly once the proxy forwards again; they are
  measured on one machine and say nothing about a real network partition, where the TCP state differs.

## Consequences
- The suite is not part of `pnpm test`, PR CI or the mutation suite (it needs Docker and takes about 20 s plus the
  image build). It runs on demand in the `Faults` workflow (`workflow_dispatch`), which uploads the raw file.
- **T6** (Redis down while token leasing is on) is added with ADR-0053.
