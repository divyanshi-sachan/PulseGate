# ADR-0055: Capacity and soak on Linux: tooling

- **Status:** Accepted (tooling implemented; **no Linux results exist yet**)
- **Date:** 2026-10-31
- **Source:** `docs/plans/portfolio-improvements.md` §6, decision D2 (GitHub `ubuntu-latest`, 3 repeats).
- **Amends:** ADR-0046 (benchmarks): reports from a shared CI runner are normally never published.

## Decision
- **Exception to ADR-0046, only for this workflow:** aggregates of **3 repeats** from a GitHub-hosted runner may be committed
  under `benchmarks/reports/linux/`, each labelled "shared runner" and showing min / median / max and the spread. A single
  run, a quick profile or a run with a failed gate is never published. No "sustained X rps per core" claim is made before
  three passing repeats exist.
- **Workflow** `.github/workflows/linux-bench.yml` (`workflow_dispatch`: scenarios, repeats, soak minutes and rate): runs
  `pnpm bench` N times in the full profile, aggregates, uploads the raw files.
- **Aggregation** `scripts/linux-aggregate.ts`: refuses fewer than 3 repeats, differing scenario sets, failed gates and
  missing or non-finite values; never invents a number.
- **Soak** `benchmarks/k6/soak.js` + `BENCH_ONLY=SOAK` in `scripts/bench.sh` (`SOAK_MINUTES`, `SOAK_RATE`): constant-rate
  200s only; the gateway's `/metrics` is scraped every 30 s into `soak.metrics.jsonl`. `judgeSoak` applies the plan's
  pre-registered criteria: median heap and RSS of the last 10 minutes ≤ 110 % of minutes 10-20; failing means "investigate
  a leak". It needs at least 20 minutes of samples. Latency and throughput stay informational.
- **Meta:** `meta.runner` records `type` (`BENCH_RUNNER`, default `local`), OS and repeat number.

## Not done (and not claimed)
- No benchmark or soak has been run; there are no Linux numbers.
- The `docker-compose.capacity.yml` cpuset isolation and the stepped knee scenario of the plan are **not implemented**;
  a 4-vCPU runner without pinning would let the load generator compete with the gateway.
- Wiring the soak verdict and `soak.metrics.jsonl` into `bench-report.ts` (the verdict function and parser exist and are tested).
- Tracing and lease A/B rows.

## Verified
Unit tests for `spread`, `aggregate` refusals, `judgeSoak` and the metrics parser (`scripts/linux-aggregate.test.ts`).
