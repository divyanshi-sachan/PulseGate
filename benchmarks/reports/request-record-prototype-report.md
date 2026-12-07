# Request-record prototype: measurements and verdict (M0 item E)

**Environment:** Apple M5, Docker Desktop (bench stack: gateway 2 CPUs / 512 MiB, k6 container, mock upstreams), Node v26.4.0,
worktree based on commit 6745d2e (the parent's later uncommitted work is not in it). **Single session, one machine, not a
baseline.** Raw files: `benchmarks/reports/raw/records-alloc/`, `records-k1/`, `records-retained.json` (raw directory, not tracked).

**What was run, exactly**

- _Allocation/time:_ `scripts/bench-request-records-matrix.sh`: 1,000,000 `fastify.inject` requests (32 concurrent, real in-process
  upstream, 20,000 warm-up), each configuration in its own process, 3 rounds alternating **pristine HEAD / prototype off /
  prototype on (1,000 records)**. Allocation = V8 `total_allocated_bytes` delta.
- _Retained per record:_ `scripts/bench-request-records-retained.sh`: 1,000 real requests, then the 1,000 real records are cloned
  100 times and 100,000 held records are measured after GC. (The on-minus-off retained difference of a single run is noise of about
  +-10 MB and is not used.)
- _K1:_ `scripts/bench-request-records-k6.sh`: the repo's compose files, k6 image and `steady.js TARGET=gateway RATE=500`, **full profile
  (60 s measured window)**, 3 repeats alternating off/on. The only config difference is `admin.requestRecords.maxEntries: 1000`
  (`config/routes.bench-records.yaml`). This is not the full `BENCH_ONLY=K1` (which also runs 250 and 1,000 rps).
- Summary and criteria: `scripts/bench-request-records-summary.ts`.

## Allocation and time (1,000,000 `fastify.inject` requests per run)

| configuration                 | allocated B/request (runs) | median | µs/request (runs)  | median µs |
| ----------------------------- | -------------------------- | ------ | ------------------ | --------- |
| pristine HEAD                 | 89679 / 89846 / 89757      | 89757  | 77.0 / 93.1 / 77.3 | 77.3      |
| prototype, off                | 89842 / 90348 / 89712      | 89842  | 79.6 / 93.7 / 77.8 | 79.6      |
| prototype, on (1,000 records) | 90839 / 90868 / 90798      | 90839  | 90.3 / 88.7 / 85.1 | 88.7      |

- on minus off: **997 B allocated per request, 9.0 µs per request** (in-process inject path)
- off minus pristine: 86 B and 2.3 µs per request
- retained per record (direct measurement, 100,000 held records): **767 B** (serialized size 393 B); ring of 1,000 records about **749 KiB**

## K1 at 500 rps through the bench harness (full profile, measured window only)

| run   | p50 ms | p99 ms | gateway CPU avg % (100 % = one CPU) | requests | k6 exit |
| ----- | ------ | ------ | ----------------------------------- | -------- | ------- |
| off 1 | 0.465  | 2.481  | 39.2                                | 30001    | 0       |
| off 2 | 0.476  | 2.536  | 36.2                                | 30002    | 0       |
| off 3 | 0.502  | 3.309  | 37.6                                | 29996    | 0       |
| on 1  | 0.504  | 2.584  | 37.1                                | 30001    | 0       |
| on 2  | 0.473  | 3.119  | 39.6                                | 30001    | 0       |
| on 3  | 0.494  | 3.407  | 37.3                                | 30002    | 0       |

Median on minus median off: **p50 +0.017 ms, p99 +0.582 ms, CPU -0.3 points**.

## Acceptance criteria (fixed before measuring, not tuned)

| criterion                                                 | result   | measured                                         |
| --------------------------------------------------------- | -------- | ------------------------------------------------ |
| ring <= 1 MiB at 1,000 records                            | PASS     | 749 KiB                                          |
| retained <= 1 KiB per record                              | PASS     | 767 B                                            |
| on-mode delta p50 <= 0.05 ms                              | PASS     | 0.017 ms                                         |
| **on-mode delta p99 <= 0.20 ms**                          | **FAIL** | **0.582 ms**                                     |
| on-mode CPU delta <= 3 points                             | PASS     | -0.3 points                                      |
| off-mode within noise (time/request vs run-to-run spread) | PASS     | 2.3 µs vs spread 16.1 µs                         |
| change confined: new module + at most 3 existing files    | PASS     | 3 (`app.ts`, `proxy-service.ts`, `config/schema.ts`) |

**Verdict: NO-GO under the rule as fixed (the p99 criterion fails).**

## Notes

- **The p99 noise exceeds the delta:** the three _off_ runs alone span p99 2.481-3.309 ms (0.83 ms) while the on-off median difference is
  0.582 ms, so with 3 repeats the p99 criterion cannot separate the prototype from run-to-run noise. The criterion was not changed. A
  re-run with more repeats or longer windows would be a new, separately registered measurement.
- p50 and CPU are inside budget; in-process on-mode cost is +997 B allocated and +9 µs per request (about 1 % of the 90 KB the
  whole inject path allocates per request).
- **Finding:** the final upstream attempt settles when the response body ends, a tick _after_ `recordCompletion` runs. The record therefore
  shares its `attempts` array by reference with the request.
- Tests: 15 in `apps/gateway/test/request-records.test.ts` (200, cache hit, coalesced, 404/405/400/401/429, retry with per-attempt targets,
  timeout, CIRCUIT_OPEN and half-open probe, client abort, parser errors excluded, seeded secrets, ring bound, age expiry, off by default,
  token required). The rest of the gateway and config suites still pass (334). Two mutation entries
  (`request-record-includes-request-data`, `request-record-ring-unbounded`) are killed.
