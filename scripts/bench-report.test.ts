import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acceptedInterval,
  q13Verdict,
  redisScriptCalls,
  refillClusters,
  describeSaturation,
  evaluate,
  formatErrors,
  generate,
  metricDelta,
  num,
  parseMemory,
  parsePrometheus,
  percentile,
  readRaw,
  render,
  summarizeStats,
  type K6Summary,
  type RawRun,
  type ScenarioData,
} from './bench-report.ts';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop() ?? '', { recursive: true, force: true });
});

describe('parsing measured files', () => {
  it('parses Prometheus text and sums matching series', () => {
    const before = parsePrometheus(
      [
        '# HELP pulsegate_requests_total x',
        'pulsegate_requests_total{route="a",status_class="2xx",code="none"} 10',
        'pulsegate_requests_total{route="a",status_class="4xx",code="RATE_LIMIT_EXCEEDED"} 2',
        'pulsegate_requests_total{route="b",status_class="2xx",code="none"} 5',
      ].join('\n'),
    );
    const after = parsePrometheus(
      [
        'pulsegate_requests_total{route="a",status_class="2xx",code="none"} 25',
        'pulsegate_requests_total{route="a",status_class="4xx",code="RATE_LIMIT_EXCEEDED"} 3',
        'pulsegate_requests_total{route="b",status_class="2xx",code="none"} 5',
      ].join('\n'),
    );
    expect(metricDelta(before, after, 'pulsegate_requests_total', { route: 'a' })).toBe(16);
    expect(
      metricDelta(before, after, 'pulsegate_requests_total', { route: 'a', status_class: '4xx' }),
    ).toBe(1);
    expect(metricDelta(before, after, 'pulsegate_requests_total', { route: 'b' })).toBe(0);
  });

  it('parses docker stats memory and summarizes per service', () => {
    expect(parseMemory('123.5MiB / 512MiB')).toBe(123.5 * 1024 ** 2);
    expect(parseMemory('1.5GiB / 2GiB')).toBe(1.5 * 1024 ** 3);
    expect(parseMemory('900kB / 1MB')).toBeNaN(); // lowercase k is not docker's format: refuse, don't guess
    const usage = summarizeStats([
      JSON.stringify({
        t: 1,
        s: { Name: 'pulsegate-bench-gateway-1', CPUPerc: '10.00%', MemUsage: '64MiB / 512MiB' },
      }),
      JSON.stringify({
        t: 2,
        s: { Name: 'pulsegate-bench-gateway-1', CPUPerc: '30.00%', MemUsage: '80MiB / 512MiB' },
      }),
      JSON.stringify({
        t: 2,
        s: {
          Name: 'pulsegate-bench-k6-run-9f3c2a1b',
          CPUPerc: '150.00%',
          MemUsage: '90MiB / 1GiB',
        },
      }),
      '',
    ]);
    // A one-off `compose run` container is reported as k6.
    expect(usage['k6']).toMatchObject({ samples: 1, cpuMaxPct: 150 });
    expect(usage['gateway']).toEqual({
      samples: 2,
      cpuAvgPct: 20,
      cpuMaxPct: 30,
      memMaxBytes: 80 * 1024 ** 2,
    });
  });

  it('uses nearest-rank percentiles', () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(values, 0.99)).toBe(99);
    expect(percentile(values, 0.5)).toBe(50);
    expect(percentile([], 0.5)).toBeNaN();
  });
});

describe('saturation ramp (K9)', () => {
  const second = (n: number, slowMs = 0, errors = 0) => ({
    durations: Array.from({ length: n }, (_, i) => (i === 0 && slowMs > 0 ? slowMs : 1)).concat(
      slowMs > 0 ? Array<number>(Math.ceil(n / 50)).fill(slowMs) : [],
    ),
    errors,
  });

  it('reports an isolated slow second as a stall, not as saturation', () => {
    const run = new Map([
      [100, second(100)],
      [101, second(200, 250)],
      [102, second(300)],
      [103, second(50)], // partial last second: never judged
    ]);
    const text = describeSaturation(run);
    expect(text).toContain(
      'no sustained breach in the tested range: the last full second completed 300 responses',
    );
    expect(text).toContain('Isolated breaching seconds (transient stalls, not saturation): t+1 s');
  });

  it('reports saturation only after 3 consecutive breaching seconds', () => {
    const run = new Map([
      [0, second(100)],
      [1, second(200, 0, 5)],
      [2, second(300, 0, 10)],
      [3, second(400, 0, 20)],
      [4, second(10)],
    ]);
    expect(describeSaturation(run)).toMatch(/^sustained breach .* from t\+1 s/);
  });
});

describe('derived rate-limit interval (plan §3a)', () => {
  it('is C + floor(rho * span), widened by the first and last request durations', () => {
    // 10 s send span, first request 2 ms, last 3 ms: [10 + floor(2 * 9.998), 10 + floor(2 * 10.003)] = [29, 30].
    const responses = [
      { startMs: 1_000, durationMs: 2, status: 200 },
      { startMs: 6_000, durationMs: 1, status: 429 },
      { startMs: 11_000, durationMs: 3, status: 429 },
    ];
    expect(acceptedInterval(responses, 10, 2)).toEqual({ low: 29, high: 30, spanMs: 10_000 });
  });

  it('is one value when the span is far from a token boundary, two when it straddles one', () => {
    const at = (spanMs: number) => [
      { startMs: 0, durationMs: 1, status: 200 },
      { startMs: spanMs, durationMs: 1, status: 200 },
    ];
    // rho * span = 4 * 10.125 = 40.5 (+/- 0.004): floor is 40 either way.
    expect(acceptedInterval(at(10_125), 20, 4)).toMatchObject({ low: 60, high: 60 });
    // 4 * 10.250 = 41.0 sits on a boundary: the timing tolerance allows 40 or 41.
    expect(acceptedInterval(at(10_250), 20, 4)).toMatchObject({ low: 60, high: 61 });
  });

  it('has no interval without responses', () => {
    expect(acceptedInterval([], 10, 2).low).toBeNaN();
  });
});

function metrics(lines: string[]): ReturnType<typeof parsePrometheus> {
  return parsePrometheus(lines.join('\n'));
}

function k4Scenario(
  over: { metricHits?: number; mockMisses?: number; k6Cache?: string[] } = {},
): ScenarioData {
  const k6Cache = over.k6Cache ?? Array<string>(50).fill('HIT');
  const raw: RawRun = {
    responses: k6Cache.map((cache) => ({
      tags: { route: 'bench-cached', status: '200', cache, phase: 'measure' },
      timeMs: 0,
    })),
    durations: [],
    bySubject: new Map(),
    perSecond: new Map(),
    measureSpanMs: 10_000,
  };
  const hits = over.metricHits ?? k6Cache.filter((c) => c === 'HIT').length;
  const admin = (hit: number) => ({
    routes: [
      {
        id: 'bench-cached',
        series: { window: { counters: { cache: { hit, miss: 0, bypass: 0 } } } },
      },
    ],
  });
  return {
    name: 'k4-cache',
    exitCode: 0,
    summary: {
      metrics: {
        'http_reqs{phase:measure}': { values: { count: 50 } },
        'http_req_duration{phase:measure}': {
          values: { avg: 1, med: 1, 'p(90)': 2, 'p(95)': 2, 'p(99)': 3, max: 4, count: 50 },
        },
      },
    },
    raw,
    snap: {
      metricsBefore: metrics([]),
      metricsAfter: metrics([
        `pulsegate_cache_requests_total{route="bench-cached",result="hit"} ${String(hits)}`,
        `pulsegate_requests_total{route="bench-cached",status_class="2xx",code="none"} ${String(k6Cache.length)}`,
      ]),
      metrics2Before: [],
      metrics2After: [],
      ordersBefore: { total: 0, byPath: {} },
      ordersAfter: {
        total: 0,
        byPath: over.mockMisses === undefined ? {} : { '/bench/cached/k4': over.mockMisses },
      },
      adminBefore: admin(0),
      adminAfter: admin(k6Cache.filter((c) => c === 'HIT').length),
    },
    usage: {},
    health: undefined,
  };
}

describe('K4 reconciliation gates', () => {
  it('pass when k6, /metrics, the admin API and the mock agree', () => {
    const result = evaluate(k4Scenario(), 10);
    expect(result.gates.filter((g) => !g.pass)).toEqual([]);
    expect(result.details[0]).toContain('hit ratio (measured): 50 / 50 = 100.000 %');
    expect(result.achievedRps).toBe(5);
  });

  it('fail when /metrics disagrees with k6', () => {
    const failed = evaluate(k4Scenario({ metricHits: 49 }), 10).gates.filter((g) => !g.pass);
    expect(failed.map((g) => g.name)).toContain('k6 HIT = /metrics hit delta');
  });

  it('fail when the upstream received requests k6 did not see as misses', () => {
    const failed = evaluate(k4Scenario({ mockMisses: 3 }), 10).gates.filter((g) => !g.pass);
    expect(failed.map((g) => g.name)).toContain('k6 MISS = requests the mock received for the key');
  });

  it('fail on any bypass', () => {
    const failed = evaluate(k4Scenario({ k6Cache: ['HIT', 'BYPASS'] }), 10).gates.filter(
      (g) => !g.pass,
    );
    expect(failed.map((g) => g.name)).toContain('no bypass');
  });
});

describe('Q15 evidence per Redis window', () => {
  it("reports each instance's max event-loop stall and the fail-closed 503s", () => {
    const scenario = k4Scenario();
    const k8: ScenarioData = {
      ...scenario,
      name: 'k8-tput-1-r2',
      raw: {
        ...scenario.raw,
        responses: [
          { tags: { route: 'bench-redis-plain', status: '200' }, timeMs: 0 },
          { tags: { route: 'bench-redis-plain', status: '503' }, timeMs: 0 },
        ],
      },
      snap: {
        ...scenario.snap,
        metricsAfter: parsePrometheus(
          [
            'pulsegate_nodejs_eventloop_lag_max_seconds 0.0941',
            'pulsegate_rate_limiter_unavailable_total{route="bench-redis-plain"} 1',
            'pulsegate_requests_total{route="bench-redis-plain",status_class="2xx",code="none"} 1',
            'pulsegate_requests_total{route="bench-redis-plain",status_class="5xx",code="RATE_LIMITER_UNAVAILABLE"} 1',
          ].join('\n'),
        ),
        metrics2After: parsePrometheus('pulsegate_nodejs_eventloop_lag_max_seconds 0.0238'),
      },
    };
    const result = evaluate(k8, 10);
    expect(result.title).toBe('K8 Redis limiter: throughput, 1 instance');
    expect(result.eventLoopStallMs.gateway).toBeCloseTo(94.1, 6);
    expect(result.eventLoopStallMs['gateway-2']).toBeCloseTo(23.8, 6);
    expect(result.limiterUnavailable).toBe(1);
    // The strict gate still fails on the 503: the evidence explains it, it doesn't excuse it.
    expect(result.gates.find((g) => g.name === 'statuses only 200')?.pass).toBe(false);

    const meta = {
      profile: 'full',
      startedAt: '2026-10-24T00:00:00.000Z',
      host: { cpuModel: 'Test CPU', logicalCpus: 4, memoryBytes: 1024 ** 3, os: 'test' },
      docker: {
        serverVersion: '29',
        operatingSystem: 'test',
        cpus: 4,
        memoryBytes: 1024 ** 3,
        composeVersion: '2',
      },
      limits: {},
      versions: {},
      git: { commit: 'abc', dirtyFiles: 0 },
      workloadHashes: {},
    };
    const recorded = render(
      { ...meta, redisLimiter: { commandTimeoutMs: 350, failurePolicy: 'closed' } },
      'run',
      [result],
      {},
    );
    expect(recorded).toContain(
      'Limiter in this run: `commandTimeoutMs` 350 ms, `redisFailurePolicy` closed.',
    );
    expect(recorded).toContain('| k8-tput-1-r2 | 50 | 94.1 | 23.8 | 1 |');
    // Older runs: say it isn't recorded rather than assume a value.
    expect(render(meta, 'run', [result], {})).toContain("not recorded in this run's metadata");
  });
});

const BASELINE = { requestDeduplication: false };

describe('Q13 stampede evaluation (no deduplication, ADR-0049)', () => {
  /** A herd-like run: `refills` clusters of `perRefill` MISSes 2 s apart, HITs in between. */
  function stampede(
    name: string,
    opts: {
      refills: number;
      perRefill: number;
      upstream?: number;
      inFlight?: number;
      gatewayMemMiB?: number;
    },
  ): ScenarioData {
    const base = k4Scenario();
    const responses: RawRun['responses'] = [];
    const durations: RawRun['durations'] = [];
    for (let r = 0; r < opts.refills; r++) {
      for (let i = 0; i < 20; i++) {
        const cache = i < opts.perRefill ? 'MISS' : 'HIT';
        const timeMs = r * 2000 + i * 2;
        const tags = { route: 'bench-stampede', status: '200', cache, phase: 'measure' };
        responses.push({ tags, timeMs });
        durations.push({ tags, timeMs, durationMs: cache === 'MISS' ? 300 : 1 });
      }
    }
    const misses = opts.refills * opts.perRefill;
    const path = name === 'q13-control' ? '/bench/stampede/control' : '/bench/stampede/herd';
    return {
      ...base,
      name,
      raw: { ...base.raw, responses, durations },
      snap: {
        ...base.snap,
        metricsAfter: parsePrometheus(
          [
            `pulsegate_cache_requests_total{route="bench-stampede",result="miss"} ${String(misses)}`,
            `pulsegate_requests_total{route="bench-stampede",status_class="2xx",code="none"} ${String(responses.length)}`,
          ].join('\n'),
        ),
        ordersBefore: { total: 0, byPath: {} },
        ordersAfter: {
          total: misses,
          byPath: { [path]: opts.upstream ?? misses },
          maxInFlight: { [path]: opts.inFlight ?? opts.perRefill },
        },
      },
      usage: {
        gateway: {
          samples: 10,
          cpuAvgPct: 10,
          cpuMaxPct: 20,
          memMaxBytes: (opts.gatewayMemMiB ?? 80) * 1024 ** 2,
        },
      },
    };
  }

  it('herd: one upstream call per refill passes; many per refill fails the deduplication gate', () => {
    const single = evaluate(stampede('q13-herd', { refills: 3, perRefill: 1 }), 10);
    expect(single.gates.filter((g) => !g.pass)).toEqual([]);
    expect(single.q13).toEqual({ medianPerRefill: 1, refills: 3, originPeakInFlight: 1 });
    const stampeding = evaluate(stampede('q13-herd', { refills: 3, perRefill: 12 }), 10);
    expect(stampeding.gates.filter((g) => !g.pass).map((g) => g.name)).toEqual([
      'upstream calls ≤ refills + counted hand-offs (one fill per refill)',
    ]);
  });

  it('clusters MISSes into refills by time gaps', () => {
    expect(refillClusters(stampede('q13-herd', { refills: 3, perRefill: 12 }).raw)).toEqual([
      12, 12, 12,
    ]);
  });

  it('gates pass when k6, /metrics and the mock agree, and record per-refill amplification', () => {
    const result = evaluate(stampede('q13-herd', { refills: 3, perRefill: 12 }), 10, BASELINE);
    expect(result.gates.filter((g) => !g.pass)).toEqual([]);
    expect(result.q13).toEqual({ medianPerRefill: 12, refills: 3, originPeakInFlight: 12 });
  });

  it('fails when the upstream received calls k6 did not see as misses', () => {
    const failed = evaluate(
      stampede('q13-herd', { refills: 3, perRefill: 12, upstream: 40 }),
      10,
      BASELINE,
    ).gates.filter((g) => !g.pass);
    expect(failed.map((g) => g.name)).toContain('k6 MISS = upstream calls (mock /_stats)');
  });

  it('applies the decision rule: amplification AND (in-flight OR memory)', () => {
    const control = evaluate(
      stampede('q13-control', { refills: 3, perRefill: 1, gatewayMemMiB: 80 }),
      10,
      BASELINE,
    );
    const big = evaluate(
      stampede('q13-herd', { refills: 3, perRefill: 12, gatewayMemMiB: 90 }),
      10,
      BASELINE,
    );
    expect(q13Verdict(big, control).implement).toBe(true); // 12 ≥ 10 and in-flight 12 ≥ 10
    const small = evaluate(
      stampede('q13-herd', { refills: 3, perRefill: 4, gatewayMemMiB: 90 }),
      10,
      BASELINE,
    );
    expect(q13Verdict(small, control).implement).toBe(false); // 4 < 10
    const lowInFlight = evaluate(
      stampede('q13-herd', { refills: 3, perRefill: 12, inFlight: 3, gatewayMemMiB: 90 }),
      10,
      BASELINE,
    );
    expect(q13Verdict(lowInFlight, control).implement).toBe(false); // in-flight 3, memory +10 MiB: neither cost met
  });

  it('burst: requires exactly N upstream calls and a start spread under the upstream delay', () => {
    const run = stampede('q13-burst-n20-r1', { refills: 1, perRefill: 20 }); // all 20 miss, as in a real burst
    expect(evaluate(run, 10, BASELINE).gates.filter((g) => !g.pass)).toEqual([]);
    const wrongN = evaluate({ ...run, name: 'q13-burst-n50-r1' }, 10, BASELINE).gates.filter(
      (g) => !g.pass,
    );
    expect(wrongN.map((g) => g.name)).toContain(
      'upstream calls = N (no coalescing: every simultaneous request misses)',
    );
    const spread = {
      ...run,
      raw: {
        ...run.raw,
        durations: [...run.raw.durations, { tags: {}, timeMs: 10_000, durationMs: 1 }],
      },
    };
    expect(
      evaluate(spread, 10, BASELINE)
        .gates.filter((g) => !g.pass)
        .map((g) => g.name),
    ).toContain('all N requests started within the 300 ms upstream delay (valid burst)');
  });
});

describe('Q13 stampede evaluation with request deduplication (ADR-0050)', () => {
  /** Burst of N: one MISS (the leader) and N − 1 COALESCED, one upstream call. */
  function burst(n: number, opts: { upstream?: number; coalesced?: number } = {}): ScenarioData {
    const base = k4Scenario();
    const responses: RawRun['responses'] = [];
    const durations: RawRun['durations'] = [];
    for (let i = 0; i < n; i++) {
      const cache = i === 0 ? 'MISS' : 'COALESCED';
      const tags = { route: 'bench-stampede', status: '200', cache, phase: 'measure' };
      responses.push({ tags, timeMs: i });
      durations.push({ tags, timeMs: 300 + i, durationMs: 300 });
    }
    return {
      ...base,
      name: `q13-burst-n${String(n)}-r1`,
      raw: { ...base.raw, responses, durations },
      snap: {
        ...base.snap,
        metricsAfter: parsePrometheus(
          [
            'pulsegate_cache_requests_total{route="bench-stampede",result="miss"} 1',
            `pulsegate_cache_requests_total{route="bench-stampede",result="coalesced"} ${String(opts.coalesced ?? n - 1)}`,
            `pulsegate_requests_total{route="bench-stampede",status_class="2xx",code="none"} ${String(n)}`,
          ].join('\n'),
        ),
        ordersBefore: { total: 0, byPath: {} },
        ordersAfter: {
          total: opts.upstream ?? 1,
          byPath: { '/bench/stampede/burst': opts.upstream ?? 1 },
          maxInFlight: { '/bench/stampede/burst': 1 },
        },
      },
    };
  }

  it('burst: one upstream call and N − 1 coalesced responses', () => {
    expect(evaluate(burst(50), 10).gates.filter((g) => !g.pass)).toEqual([]);
  });

  it('burst: fails if the upstream saw more than one call (deduplication broken)', () => {
    // 50 misses reaching the upstream would also break the k6/mock reconciliation, which is the point.
    const failed = evaluate(burst(50, { upstream: 50 }), 10).gates.filter((g) => !g.pass);
    expect(failed.map((g) => g.name)).toContain(
      'upstream calls = 1 (request deduplication: every simultaneous request shares one fill)',
    );
  });
});

describe('honesty rules', () => {
  it('never rounds a real server error away', () => {
    expect(formatErrors(1, (1 / 37_491) * 100, 'k8')).toBe('1 (0.0027 %)');
    expect(formatErrors(0, 0, 'k1')).toBe('0');
    expect(() => formatErrors(0, Number.NaN, 'k1')).toThrow('missing measured value');
  });

  it('refuses to format a missing measured value', () => {
    expect(() => num(Number.NaN, 2, 'k1 p99')).toThrow('missing measured value: k1 p99');
    expect(num(1.234, 2, 'x')).toBe('1.23');
  });

  async function runDir(withSummary: boolean, p99: number | undefined): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'pulsegate-bench-'));
    dirs.push(dir);
    const meta = {
      profile: 'quick',
      startedAt: '2026-10-24T00:00:00.000Z',
      host: { cpuModel: 'Test CPU', logicalCpus: 4, memoryBytes: 8 * 1024 ** 3, os: 'test' },
      docker: {
        serverVersion: '29',
        operatingSystem: 'test',
        cpus: 4,
        memoryBytes: 4 * 1024 ** 3,
        composeVersion: '2',
      },
      limits: { gateway: { cpus: 2, memory: '512m' } },
      versions: { node: 'v26' },
      git: { commit: 'abc', dirtyFiles: 0 },
      workloadHashes: { 'config/routes.bench.yaml': 'f00' },
    };
    await writeFile(join(dir, 'meta.json'), JSON.stringify(meta));
    const summary: K6Summary = {
      metrics: {
        'http_reqs{phase:measure}': { values: { count: 2 } },
        'http_req_duration{phase:measure}': {
          values: {
            avg: 1,
            med: 1,
            'p(90)': 1,
            'p(95)': 1,
            ...(p99 === undefined ? {} : { 'p(99)': p99 }),
            max: 2,
          },
        },
      },
    };
    if (withSummary) await writeFile(join(dir, 'k1-r50.summary.json'), JSON.stringify(summary));
    const point = (metric: string, value: number, tags: Record<string, string>) =>
      JSON.stringify({
        type: 'Point',
        metric,
        data: { time: '2026-10-24T00:00:01.000Z', value, tags },
      });
    const raw = [
      point('pg_responses', 1, {
        route: 'bench-plain',
        status: '200',
        cache: '-',
        phase: 'measure',
      }),
      point('pg_responses', 1, {
        route: 'bench-plain',
        status: '200',
        cache: '-',
        phase: 'measure',
      }),
      point('http_req_duration', 1, { status: '200', phase: 'measure' }),
    ].join('\n');
    await writeFile(join(dir, 'k1-r50.k6.json.gz'), gzipSync(raw));
    await writeFile(join(dir, 'k1-r50.exit'), '0\n');
    await writeFile(join(dir, 'k1-r50.before.metrics.txt'), '');
    await writeFile(
      join(dir, 'k1-r50.after.metrics.txt'),
      'pulsegate_requests_total{route="bench-plain",status_class="2xx",code="none"} 2\n',
    );
    await writeFile(
      join(dir, 'k1-r50.before.orders.json'),
      JSON.stringify({ total: 0, byPath: {} }),
    );
    await writeFile(
      join(dir, 'k1-r50.after.orders.json'),
      JSON.stringify({ total: 2, byPath: { '/bench/plain/item': 2 } }),
    );
    await writeFile(join(dir, 'k1-r50.before.admin.json'), '{}');
    await writeFile(join(dir, 'k1-r50.after.admin.json'), '{}');
    return dir;
  }

  it('writes a report from complete raw files, with environment and checksums', async () => {
    const { markdown, failed } = await generate(await runDir(true, 1.5));
    expect(failed).toEqual([]);
    expect(markdown).toContain('Test CPU (4 logical CPUs)');
    expect(markdown).toContain('| k1-r50 | 50 rps, fixed 1 KiB body |');
    expect(markdown).toContain('k1-r50.k6.json.gz');
    expect(markdown).toContain('**Quick profile:**');
  });

  it('refuses when a measured statistic is missing', async () => {
    await expect(generate(await runDir(true, undefined))).rejects.toThrow(
      'missing measured value: k1-r50 p99',
    );
  });

  it('refuses when a raw file is missing', async () => {
    const dir = await runDir(true, 1);
    await rm(join(dir, 'k1-r50.after.orders.json'));
    await expect(generate(dir)).rejects.toThrow('missing raw file: k1-r50.after.orders.json');
  });

  it('refuses an empty run', async () => {
    await expect(generate(await runDir(false, 1))).rejects.toThrow('no scenario summaries');
  });

  it('reads per-subject timings and the measured span from raw k6 output', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pulsegate-raw-'));
    dirs.push(dir);
    const line = (time: string, value: number, status: string) =>
      JSON.stringify({
        type: 'Point',
        metric: 'http_req_duration',
        data: { time, value, tags: { status, subject: '3', phase: 'measure' } },
      });
    await writeFile(
      join(dir, 'x.gz'),
      gzipSync(
        [
          line('2026-10-24T00:00:00.010Z', 10, '200'),
          line('2026-10-24T00:00:02.005Z', 5, '429'),
        ].join('\n'),
      ),
    );
    const raw = await readRaw(join(dir, 'x.gz'));
    expect(raw.bySubject.get('3')?.map((r) => [r.durationMs, r.status])).toEqual([
      [10, 200],
      [5, 429],
    ]);
    expect(raw.measureSpanMs).toBe(2005);
  });
});

describe('token leasing evaluation (ADR-0053)', () => {
  it('counts Redis script calls from commandstats and ignores a run without them', () => {
    const base = k4Scenario();
    const withStats = (before: string, after: string) => ({
      ...base,
      snap: { ...base.snap, redisBefore: before, redisAfter: after },
    });
    expect(
      redisScriptCalls(
        withStats(
          'cmdstat_evalsha:calls=10,usec=1\ncmdstat_eval:calls=1,usec=1',
          'cmdstat_evalsha:calls=110,usec=1\ncmdstat_eval:calls=2,usec=1',
        ),
      ),
    ).toBe(101);
    expect(redisScriptCalls(base)).toBeUndefined();
  });
});
