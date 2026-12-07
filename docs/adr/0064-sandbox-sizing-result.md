# ADR-0064: Sandbox sizing result (pool matrix)

- **Status:** Accepted. First run NO-GO; second run (after the re-plan below) **GO at M = 48**.
- **Date:** 2026-11-04
- **Source:** `benchmarks/reports/20261104T040955Z-apple-m5-pool-matrix.md` (single local run, Apple M5, Docker Desktop,
  2-CPU gateway limit, 4 configs x 3 repeats x 5 min idle / 6 min loaded, commit 6745d2e + dirty tree). Budgets were fixed
  in LIVE_DEMO_ARCHITECTURE.md section 4d before measuring and are **not** changed here.

## Result
The report script's verdict: NO-GO, M = 12 fails. Failing checks (same at every M, including the M = 1 control):
- **Filtered `stats`** for 5 routes: 254-266 KiB against 64 KiB. It does not shrink with M because the payload is per
  route (about 52 KiB each for the 300 s window with series), so the budget was derived from a wrong per-route estimate.
- **Filtered `upstreams`** for 2 upstreams: 36-40 KiB against 16 KiB (same cause).
- **Event-loop stall per scrape interval:** 34-209 ms against 50 ms, also at M = 1, so it is not driven by pool size;
  the gauge covers the whole interval and also catches load-generator and Docker Desktop effects.
- **Filtered poll p95 under load** at M = 12: 40.7-44.3 ms against 40 ms (50 ms x 0.8).
- Run hygiene: one idle phase collected too few scrapes (23 of about 91) and lacked unfiltered sizes; the docker-stats
  and delivered-load checks failed in some repeats (the machine was not quiet).

Passing with wide margin even at M = 48: scrape size (0.17 MiB raw, 10.7 KiB gzip), scrape time, heap growth, RSS,
CPU (about 7 % loaded, 0.5 % idle). Memory and CPU are therefore not what limits the pool.

## Decision
No pool size is chosen. The sequence stops at this gate (roadmap section 7, item D) until the owner decides how to
re-plan. Options for the owner: re-baseline the response-size budgets from a measured per-route size and re-run;
reduce the filtered payload (for example a window or series parameter); measure event-loop stall differently. Any
change to a budget is a new, dated decision made before the next run, never after seeing it.

## Re-plan (2026-12-07, fixed before the second run)
Owner's decision: shrink the responses, fix the stall measure, then re-run.
- `stats` and `upstreams` accept `buckets=0..30`; the playground (and the probe) poll with `buckets=1`. The 64 KiB and
  16 KiB budgets and the 50 ms poll budget are unchanged.
- The event-loop check becomes the median over scrape intervals of `eventloop_lag_p99`, limit 50 ms with the same 20 %
  margin. The interval maximum failed on the M = 1 control, so it cannot rank pool sizes; it is still reported.
- Every other budget, the rule and the repeats are unchanged. The run is kept awake with `caffeinate`.

## Second run (2026-12-07)
`benchmarks/reports/20261207T090218Z-apple-m5-pool-matrix.md` (single local run, same machine and limits): **GO, M = 48**.
M = 12, 24 and 48 pass every budget with the margin in all repeats. Filtered `stats` 17.5 KiB, `upstreams` 4.0 KiB, poll
p95 33.5 ms at M = 48; RSS 174 MiB; CPU 7 % loaded. The M = 1 control failed one check (filtered poll p95 about 56 ms,
all repeats); the cause was not investigated, and the rule ranks only 48, 24 and 12. Provisional pool: 48 sets (12 lanes
x 4 generations), to be re-measured on the chosen Linux host before launch.
