import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { countSeries, metricValue } from './pool-matrix-probe.ts';
import {
  BUDGETS,
  computeVerdict,
  evaluateRun,
  loadRun,
  median,
  parseDockerLine,
  parseSize,
  percentile,
  renderReport,
  type DockerSample,
  type Poll,
  type RepeatData,
  type RunData,
  type Scrape,
  type SetsData,
} from './pool-matrix-report.ts';

const MiB = 1024 * 1024;
const KiB = 1024;

interface Knobs {
  rawBytes?: number;
  gzipBytes?: number;
  scrapeMs?: number;
  lagS?: number;
  firstIdleLagS?: number;
  heap?: number;
  external?: number;
  rss?: number;
  cpuPct?: number; // loaded phase, docker's own scale: 100 = one CPU
  idleCpuPct?: number; // idle phase, same scale
  statsBytes?: number;
  upstreamsBytes?: number;
  pollMs?: number;
  status?: number;
  noScrapes?: boolean;
  noDocker?: boolean;
  noLoad?: boolean;
  load?: { sent?: number; completed?: number; byStatus?: Record<string, number> };
}

/** Synthetic raw data for one repeat: 60 s idle and 60 s loaded, every field controllable. */
function repeat(i: number, k: Knobs = {}): RepeatData {
  const readyAt = 1000;
  const idleEndAt = readyAt + 60_000;
  const warmupEndAt = idleEndAt + 5000;
  const loadEndAt = warmupEndAt + 60_000;
  const scrape = (t: number, first: boolean, idle: boolean): Scrape => ({
    t,
    ms: k.scrapeMs ?? 40,
    status: k.status ?? 200,
    bytes: k.rawBytes ?? 1 * MiB,
    gzipBytes: k.gzipBytes ?? 100 * KiB,
    series: { total: 100, route: 40, upstream: 20, target: 30, unscoped: 10 },
    eventLoopLagMaxS: first && idle ? (k.firstIdleLagS ?? k.lagS ?? 0.01) : (k.lagS ?? 0.01),
    eventLoopLagP99S: first && idle ? (k.firstIdleLagS ?? k.lagS ?? 0.01) : (k.lagS ?? 0.01),
    heapUsedBytes: k.heap ?? 100 * MiB,
    externalBytes: k.external ?? 10 * MiB,
    rssBytes: k.rss ?? 150 * MiB,
  });
  const scrapes = (from: number, to: number, idle: boolean): Scrape[] => {
    if (k.noScrapes === true) return [];
    const out: Scrape[] = [];
    for (let t = from; t <= to; t += 5000) out.push(scrape(t, t === from, idle));
    return out;
  };
  const polls = (from: number, to: number): Poll[] => {
    const out: Poll[] = [];
    for (let t = from; t <= to; t += 2000) {
      out.push({
        t,
        endpoint: 'stats',
        ms: k.pollMs ?? 8,
        bytes: k.statsBytes ?? 18 * KiB,
        status: k.status ?? 200,
      });
      out.push({
        t,
        endpoint: 'upstreams',
        ms: k.pollMs ?? 8,
        bytes: k.upstreamsBytes ?? 4 * KiB,
        status: k.status ?? 200,
      });
    }
    return out;
  };
  const docker: DockerSample[] = [];
  if (k.noDocker !== true)
    for (let t = 0; t <= loadEndAt; t += 1000)
      docker.push({
        t,
        cpuPct: t <= idleEndAt ? (k.idleCpuPct ?? 2) : (k.cpuPct ?? 20),
        memBytes: 120 * MiB,
      });
  const unf = (t: number): Poll[] => [
    { t, endpoint: 'stats', ms: 300, bytes: 700 * KiB, status: 200 },
    { t, endpoint: 'upstreams', ms: 120, bytes: 170 * KiB, status: 200 },
  ];
  return {
    repeat: i,
    startupMs: 900,
    phases: { startedAt: 0, readyAt, idleEndAt, warmupEndAt, loadEndAt },
    scrapes: {
      idle: scrapes(readyAt, idleEndAt, true),
      loaded: scrapes(warmupEndAt, loadEndAt, false),
    },
    filtered: { idle: polls(readyAt, idleEndAt), loaded: polls(warmupEndAt, loadEndAt) },
    unfiltered: { idle: unf(readyAt + 30_000), loaded: unf(warmupEndAt + 30_000) },
    docker,
    load:
      k.noLoad === true
        ? undefined
        : {
            offeredRps: 100,
            measureS: 60,
            sentInMeasure: k.load?.sent ?? 6000,
            completedInMeasure: k.load?.completed ?? 6000,
            byStatus: k.load?.byStatus ?? { '200': 5000, '429': 1000 },
          },
  };
}

function sets(m: number, repeats: number, k: Knobs | ((i: number) => Knobs) = {}): SetsData {
  return {
    m,
    routes: m * 5,
    upstreams: m * 2,
    targets: m * 4,
    repeats: Array.from({ length: repeats }, (_, i) =>
      repeat(i + 1, typeof k === 'function' ? k(i) : k),
    ),
  };
}

const run = (setList: SetsData[], smoke = false): RunData => ({
  runId: 'test',
  meta: { smoke },
  sets: setList,
});
const byM = (r: RunData, m: number) => {
  const found = evaluateRun(r).find((x) => x.m === m);
  if (found === undefined) throw new Error(`no M=${String(m)}`);
  return found;
};
const failing = (r: ReturnType<typeof byM>) =>
  r.repeats.flatMap((x) => x.checks.filter((c) => !c.pass).map((c) => `${c.id}:${c.phase}`));

describe('budgets and the 20 % margin', () => {
  it('a healthy configuration passes every check in every repeat', () => {
    const r = byM(run([sets(1, 3), sets(12, 3)]), 12);
    expect(failing(r)).toEqual([]);
    expect(r.complete).toBe(true);
    expect(r.pass).toBe(true);
  });

  it.each([
    ['scrape-raw', { rawBytes: 7 * MiB }, 'scrape-raw:idle'], // 7 MiB is inside the 8 MiB budget but over the margin
    ['scrape-gzip', { gzipBytes: 0.9 * MiB }, 'scrape-gzip:idle'],
    ['scrape p95 loaded', { scrapeMs: 450 }, 'scrape-p95-loaded:loaded'],
    ['scrape p95 idle', { scrapeMs: 220 }, 'scrape-p95-idle:idle'],
    ['event-loop stall', { lagS: 0.045 }, 'event-loop-stall:loaded'],
    ['heap growth', { heap: 100 * MiB + 60 * MiB }, 'heap-growth:loaded'],
    ['rss', { rss: 230 * MiB }, 'rss:loaded'],
    ['cpu idle', { idleCpuPct: 9 }, 'cpu-idle:idle'], // 9 % of one CPU = 4.5 % of the 2-CPU limit: over 0.8 x 5
    ['cpu loaded', { cpuPct: 100 }, 'cpu-loaded:loaded'], // 50 % of the limit: over 0.8 x 60? no: 48 is the line
    ['filtered stats', { statsBytes: 55 * KiB }, 'filtered-stats:loaded'],
    ['filtered upstreams', { upstreamsBytes: 14 * KiB }, 'filtered-upstreams:loaded'],
    ['filtered poll p95', { pollMs: 45 }, 'filtered-poll-p95:loaded'],
  ] as [string, Knobs, string][])(
    '%s fails when it leaves the margin',
    (name, knobs, expectedId) => {
      if (name === 'cpu loaded') knobs = { cpuPct: 110 }; // 55 % of the limit > 48 %
      const r = byM(run([sets(1, 3), sets(12, 3, knobs)]), 12);
      expect(failing(r)).toContain(expectedId);
      expect(r.pass).toBe(false);
    },
  );

  it('exactly 0.8 x the budget passes; just above fails although it is still inside the budget', () => {
    const at = byM(run([sets(1, 3), sets(12, 3, { statsBytes: 0.8 * 64 * KiB })]), 12);
    expect(failing(at)).toEqual([]);
    const above = byM(run([sets(1, 3), sets(12, 3, { statsBytes: 0.81 * 64 * KiB })]), 12);
    const check = above.repeats[0]?.checks.find(
      (c) => c.id === 'filtered-stats' && c.phase === 'loaded',
    );
    expect(check?.pass).toBe(false);
    expect(check?.withinBudget).toBe(true);
  });

  it('computes heap growth against the median of the M = 1 repeats, per phase', () => {
    const r = byM(
      run([
        sets(1, 3, (i) => ({ heap: (100 + i * 10) * MiB, external: 0 })), // control median = 110 MiB
        sets(12, 3, { heap: 150 * MiB, external: 0 }),
      ]),
      12,
    );
    const growth = r.repeats[0]?.checks.find((c) => c.id === 'heap-growth' && c.phase === 'loaded');
    expect(growth?.observed).toBe(40 * MiB);
    expect(growth?.pass).toBe(true); // 40 MiB <= 0.8 x 64 MiB = 51.2 MiB
  });

  it('the first idle scrape is excluded from the event-loop stall, later ones are not', () => {
    const startup = byM(run([sets(1, 3), sets(12, 3, { firstIdleLagS: 0.4 })]), 12);
    expect(failing(startup)).toEqual([]);
    const real = byM(run([sets(1, 3), sets(12, 3, { lagS: 0.4 })]), 12);
    expect(failing(real)).toContain('event-loop-stall:idle');
  });

  it('every budget has an id, a limit from the document and is evaluated in the right phases', () => {
    expect(BUDGETS.map((b) => [b.id, b.limit, b.phase])).toEqual([
      ['scrape-raw', 8 * MiB, 'both'],
      ['scrape-gzip', 1 * MiB, 'both'],
      ['scrape-p95-idle', 250, 'idle'],
      ['scrape-p95-loaded', 500, 'loaded'],
      ['event-loop-stall', 50, 'both'],
      ['heap-growth', 64 * MiB, 'both'],
      ['rss', 256 * MiB, 'both'],
      ['cpu-idle', 5, 'idle'],
      ['cpu-loaded', 60, 'loaded'],
      ['filtered-stats', 64 * KiB, 'both'],
      ['filtered-upstreams', 16 * KiB, 'both'],
      ['filtered-poll-p95', 50, 'both'],
    ]);
  });
});

describe('missing data fails; nothing is invented', () => {
  it('no scrapes: the metrics are undefined and the budgets fail with "missing data"', () => {
    const r = byM(run([sets(1, 3), sets(12, 3, { noScrapes: true })]), 12);
    const check = r.repeats[0]?.checks.find((c) => c.id === 'scrape-raw' && c.phase === 'loaded');
    expect(check).toMatchObject({ observed: undefined, pass: false, reason: 'missing data' });
    expect(r.pass).toBe(false);
  });

  it('no M = 1 control: heap growth is missing and fails', () => {
    const r = byM(run([sets(12, 3)]), 12);
    expect(failing(r)).toEqual(expect.arrayContaining(['heap-growth:idle', 'heap-growth:loaded']));
  });

  it('no docker samples or no workload summary fails the repeat', () => {
    expect(failing(byM(run([sets(1, 3), sets(12, 3, { noDocker: true })]), 12))).toEqual(
      expect.arrayContaining([
        'cpu-idle:idle',
        'cpu-loaded:loaded',
        'docker-idle:idle',
        'docker-loaded:loaded',
      ]),
    );
    expect(failing(byM(run([sets(1, 3), sets(12, 3, { noLoad: true })]), 12))).toContain(
      'load:loaded',
    );
  });

  it('a failed scrape or poll (non-200) fails the repeat', () => {
    expect(failing(byM(run([sets(1, 3), sets(12, 3, { status: 500 })]), 12))).toContain(
      'responses-ok:repeat',
    );
  });

  it('a missing phases file fails the repeat and leaves the CPU undefined', () => {
    const broken = sets(12, 3);
    const first = broken.repeats[0];
    if (first === undefined) throw new Error('unreachable');
    broken.repeats[0] = { ...first, phases: undefined };
    const r = byM(run([sets(1, 3), broken]), 12);
    expect(r.repeats[0]?.checks.find((c) => c.id === 'phases')?.pass).toBe(false);
    expect(r.repeats[0]?.metrics.loaded.cpuAvgPctOfLimit).toBeUndefined();
    expect(r.pass).toBe(false);
  });

  it('an invalid workload fails: 5xx or errors, or fewer than 95 % delivered', () => {
    expect(
      failing(
        byM(
          run([sets(1, 3), sets(12, 3, { load: { byStatus: { '200': 5900, '503': 100 } } })]),
          12,
        ),
      ),
    ).toContain('load-clean:loaded');
    expect(
      failing(
        byM(run([sets(1, 3), sets(12, 3, { load: { byStatus: { '200': 5990, error: 10 } } })]), 12),
      ),
    ).toContain('load-clean:loaded');
    expect(
      failing(byM(run([sets(1, 3), sets(12, 3, { load: { sent: 5000, completed: 5000 } })]), 12)),
    ).toContain('load-delivered:loaded');
  });
});

describe('verdict: the largest passing M among 48, 24, 12', () => {
  const ok = (m: number) => sets(m, 3);
  const bad = (m: number) => sets(m, 3, { rawBytes: 9 * MiB });
  const verdictOf = (setList: SetsData[], smoke = false) =>
    computeVerdict(evaluateRun(run(setList, smoke)), smoke);

  it('GO with 48 when everything passes', () => {
    expect(verdictOf([ok(1), ok(12), ok(24), ok(48)])).toMatchObject({ status: 'GO', m: 48 });
  });
  it('GO with 24 when 48 fails', () => {
    expect(verdictOf([ok(1), ok(12), ok(24), bad(48)])).toMatchObject({ status: 'GO', m: 24 });
  });
  it('GO with 12 when 48 and 24 fail', () => {
    expect(verdictOf([ok(1), ok(12), bad(24), bad(48)])).toMatchObject({ status: 'GO', m: 12 });
  });
  it('NO-GO when 12 fails, even if a larger one "passes" (it cannot)', () => {
    expect(verdictOf([ok(1), bad(12), bad(24), bad(48)])).toMatchObject({ status: 'NO-GO' });
  });
  it('one failing repeat of three fails that M', () => {
    const flaky = sets(24, 3, (i) => (i === 2 ? { lagS: 0.2 } : {}));
    expect(verdictOf([ok(1), ok(12), flaky, bad(48)])).toMatchObject({ status: 'GO', m: 12 });
  });
  it('INCOMPLETE when 12, 24 or 48 has fewer than 3 repeats or is absent', () => {
    expect(verdictOf([ok(1), ok(12), sets(24, 2), ok(48)])).toMatchObject({ status: 'INCOMPLETE' });
    expect(verdictOf([ok(1), ok(12), ok(24)])).toMatchObject({ status: 'INCOMPLETE' });
    expect(verdictOf([ok(1), ok(12), ok(24), ok(48)].slice(0, 2))).toMatchObject({
      status: 'INCOMPLETE',
    });
  });
  it('a smoke run never produces GO or NO-GO, even when every check passes', () => {
    expect(verdictOf([ok(1), ok(12), ok(24), ok(48)], true)).toMatchObject({
      status: 'INCOMPLETE',
    });
    expect(verdictOf([ok(1)], true)).toMatchObject({ status: 'INCOMPLETE' });
  });
});

describe('report rendering', () => {
  it('labels a smoke run loudly and carries no GO text', () => {
    const r = run([sets(1, 1)], true);
    const results = evaluateRun(r);
    const text = renderReport(r, results, computeVerdict(results, true));
    expect(text).toMatch(/SMOKE RUN, NOT A RESULT/);
    expect(text).toMatch(/never produce a GO or NO-GO/);
    expect(text).not.toMatch(/\*\*GO/);
    expect(text).toMatch(/INCOMPLETE/);
  });
  it('shows n/a for data that does not exist', () => {
    const r = run([sets(1, 3), sets(12, 3, { noScrapes: true })]);
    const results = evaluateRun(r);
    expect(renderReport(r, results, computeVerdict(results, false))).toMatch(/n\/a/);
  });
});

describe('parsing', () => {
  it('percentile and median use nearest rank and ignore missing values', () => {
    expect(percentile([5, 1, 3, 2, 4], 0.95)).toBe(5);
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentile([], 0.5)).toBeUndefined();
    expect(median([undefined, 4, 2, undefined])).toBe(2);
    expect(median([undefined])).toBeUndefined();
  });
  it('parses docker sizes and lines, and rejects garbage instead of guessing', () => {
    expect(parseSize('52.3MiB')).toBeCloseTo(52.3 * MiB);
    expect(parseSize('1GiB')).toBe(1024 ** 3);
    expect(parseSize('12kB')).toBe(12_000);
    expect(parseSize('lots')).toBeUndefined();
    expect(
      parseDockerLine('{"t":10,"s":{"CPUPerc":"12.5%","MemUsage":"52.3MiB / 512MiB"}}'),
    ).toEqual({ t: 10_000, cpuPct: 12.5, memBytes: 52.3 * MiB });
    expect(parseDockerLine('{"t":10,"s":{"CPUPerc":"--","MemUsage":"x"}}')).toBeUndefined();
    expect(parseDockerLine('{"t":10,"s":{}}')).toBeUndefined();
    expect(parseDockerLine('not json')).toBeUndefined();
    expect(parseDockerLine('')).toBeUndefined();
  });
  it('counts Prometheus series by the narrowest id label, ignoring comments', () => {
    const body = [
      '# HELP x help',
      '# TYPE x counter',
      'pulsegate_requests_total{route="L1g1-route",status_class="2xx"} 3',
      'pulsegate_upstream_requests_total{upstream="L1g1-orders",outcome="success"} 3',
      'pulsegate_upstream_target_state{upstream="L1g1-orders",target="t0",state="healthy"} 1',
      'pulsegate_active_requests 0',
      '',
    ].join('\n');
    expect(countSeries(body)).toEqual({ total: 4, route: 1, upstream: 1, target: 1, unscoped: 1 });
    expect(metricValue(body, 'pulsegate_active_requests')).toBe(0);
    expect(metricValue(body, 'pulsegate_missing')).toBeNull();
    expect(metricValue(body, 'pulsegate_requests_total')).toBe(3);
  });
});

describe('loading raw files', () => {
  it('reads a run directory, drops a torn JSON line and evaluates it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pool-matrix-'));
    await writeFile(join(dir, 'meta.json'), JSON.stringify({ smoke: true }));
    const base = join(dir, 'M1', 'r1');
    await mkdir(join(dir, 'M1', 'config'), { recursive: true });
    await mkdir(base, { recursive: true });
    await writeFile(
      join(dir, 'M1', 'config', 'manifest.sandbox.json'),
      JSON.stringify({
        sets: [{ routes: ['a', 'b', 'c', 'd', 'e'], upstreams: ['u', 'v'], targets: [1, 2, 3, 4] }],
      }),
    );
    const sample = repeat(1);
    await writeFile(join(base, 'startup.json'), JSON.stringify({ startupMs: 700 }));
    await writeFile(join(base, 'phases.json'), JSON.stringify(sample.phases));
    await writeFile(
      join(base, 'idle.scrapes.jsonl'),
      `${sample.scrapes.idle.map((s) => JSON.stringify(s)).join('\n')}\n{"t": 1, "ms"`,
    );
    await writeFile(
      join(base, 'loaded.scrapes.jsonl'),
      sample.scrapes.loaded.map((s) => JSON.stringify(s)).join('\n'),
    );
    await writeFile(
      join(base, 'idle.filtered.jsonl'),
      sample.filtered.idle.map((s) => JSON.stringify(s)).join('\n'),
    );
    await writeFile(
      join(base, 'loaded.filtered.jsonl'),
      sample.filtered.loaded.map((s) => JSON.stringify(s)).join('\n'),
    );
    await writeFile(join(base, 'idle.unfiltered.json'), JSON.stringify(sample.unfiltered.idle));
    await writeFile(join(base, 'loaded.unfiltered.json'), JSON.stringify(sample.unfiltered.loaded));
    await writeFile(join(base, 'load.summary.json'), JSON.stringify(sample.load));
    await writeFile(
      join(base, 'docker.stats.jsonl'),
      `${sample.docker.map((d) => JSON.stringify({ t: d.t / 1000, s: { CPUPerc: `${String(d.cpuPct)}%`, MemUsage: '120MiB / 512MiB' } })).join('\n')}\n`,
    );
    const loaded = await loadRun(dir);
    expect(loaded.meta.smoke).toBe(true);
    expect(loaded.sets).toHaveLength(1);
    expect(loaded.sets[0]).toMatchObject({ m: 1, routes: 5, upstreams: 2, targets: 4 });
    const first = loaded.sets[0]?.repeats[0];
    expect(first?.scrapes.idle).toHaveLength(sample.scrapes.idle.length); // the torn line is dropped, never repaired
    expect(first?.docker.length).toBe(sample.docker.length);
    const result = evaluateRun(loaded)[0];
    expect(result?.repeats[0]?.checks.filter((c) => !c.pass).map((c) => c.id)).toEqual([]);
  });

  it('a run with no meta.json is treated as a smoke run', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pool-matrix-'));
    await mkdir(join(dir, 'M1', 'r1'), { recursive: true });
    expect((await loadRun(dir)).meta.smoke).toBe(true);
  });
});
