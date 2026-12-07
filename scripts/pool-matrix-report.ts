/**
 * Pool-sizing matrix report (docs/product/LIVE_DEMO_ARCHITECTURE.md section 4d). Generated ONLY from the raw files of one
 * scripts/pool-matrix.sh run: nothing is typed in by hand, a number that cannot be derived from raw data is `undefined`
 * and a budget whose input is missing FAILS (never passes by default). Budgets and the go/no-go rule are those of the
 * document, fixed before measuring:
 *   - a budget passes with a 20 % margin: observed <= 0.8 x budget;
 *   - an M passes only if it has all 3 repeats and every check passes in every repeat (idle checks in the idle phase,
 *     loaded checks in the loaded phase; the workload must also be valid);
 *   - verdict = the largest passing M among 48 / 24 / 12; NO-GO if 12 fails; INCOMPLETE if any of 12 / 24 / 48 is not fully
 *     measured or the run is a smoke run (a smoke run never produces GO or NO-GO).
 *
 *   node scripts/pool-matrix-report.ts benchmarks/reports/raw/pool-matrix-<runid>
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const MiB = 1024 * 1024;
const KiB = 1024;
export const MARGIN = 0.8;
export const REQUIRED_REPEATS = 3;
export const VERDICT_SETS = [48, 24, 12] as const;

// ---- Raw data model -----------------------------------------------------------------------------------------------

export interface SeriesCounts {
  total: number;
  route: number;
  upstream: number;
  target: number;
  unscoped: number;
}
export interface Scrape {
  t: number;
  ms: number;
  status: number;
  bytes: number;
  gzipBytes: number;
  series: SeriesCounts;
  eventLoopLagMaxS: number | null;
  eventLoopLagP99S: number | null;
  heapUsedBytes: number | null;
  externalBytes: number | null;
  rssBytes: number | null;
}
export interface Poll {
  t: number;
  endpoint: 'stats' | 'upstreams';
  ms: number;
  bytes: number;
  status: number;
}
export interface DockerSample {
  /** epoch ms */
  t: number;
  /** docker's CPUPerc: 100 = one CPU */
  cpuPct: number;
  memBytes: number;
}
export interface Phases {
  startedAt: number;
  readyAt: number;
  idleEndAt: number;
  warmupEndAt: number;
  loadEndAt: number;
}
export interface LoadSummary {
  offeredRps: number;
  measureS: number;
  sentInMeasure: number;
  completedInMeasure: number;
  byStatus: Record<string, number>;
}
export interface RepeatData {
  repeat: number;
  startupMs: number | undefined;
  phases: Phases | undefined;
  scrapes: { idle: Scrape[]; loaded: Scrape[] };
  filtered: { idle: Poll[]; loaded: Poll[] };
  unfiltered: { idle: Poll[]; loaded: Poll[] };
  docker: DockerSample[];
  load: LoadSummary | undefined;
}
export interface SetsData {
  m: number;
  routes: number;
  upstreams: number;
  targets: number;
  repeats: RepeatData[];
}
export interface RunMeta {
  smoke: boolean;
  startedAt?: string;
  host?: unknown;
  docker?: unknown;
  limits?: unknown;
  versions?: unknown;
  git?: unknown;
  workload?: unknown;
  workloadHashes?: unknown;
}
export interface RunData {
  runId: string;
  meta: RunMeta;
  sets: SetsData[];
}

// ---- Small numeric helpers ----------------------------------------------------------------------------------------

export function percentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}
const max = (values: readonly number[]): number | undefined =>
  values.length === 0 ? undefined : Math.max(...values);
const mean = (values: readonly number[]): number | undefined =>
  values.length === 0 ? undefined : values.reduce((a, b) => a + b, 0) / values.length;
export function median(values: readonly (number | undefined)[]): number | undefined {
  return percentile(
    values.filter((v): v is number => v !== undefined),
    0.5,
  );
}

const UNITS: Record<string, number> = {
  b: 1,
  kb: 1000,
  kib: 1024,
  mb: 1000 ** 2,
  mib: 1024 ** 2,
  gb: 1000 ** 3,
  gib: 1024 ** 3,
};
/** "52.3MiB" -> bytes; undefined when it is not a size. */
export function parseSize(text: string): number | undefined {
  const match = /^\s*([\d.]+)\s*([A-Za-z]+)\s*$/.exec(text);
  const factor = UNITS[(match?.[2] ?? '').toLowerCase()];
  if (match === null || factor === undefined) return undefined;
  return Number(match[1]) * factor;
}

/** One `{"t": <epoch s>, "s": <docker stats json>}` line; undefined for anything unparseable (never guessed). */
export function parseDockerLine(line: string): DockerSample | undefined {
  if (line.trim() === '') return undefined;
  try {
    const row = JSON.parse(line) as { t?: number; s?: { CPUPerc?: string; MemUsage?: string } };
    const cpu = Number((row.s?.CPUPerc ?? '').replace('%', ''));
    const mem = parseSize((row.s?.MemUsage ?? '').split('/')[0] ?? '');
    if (
      typeof row.t !== 'number' ||
      !Number.isFinite(cpu) ||
      (row.s?.CPUPerc ?? '') === '' ||
      mem === undefined
    ) {
      return undefined;
    }
    return { t: row.t * 1000, cpuPct: cpu, memBytes: mem };
  } catch {
    return undefined;
  }
}

// ---- Metrics per phase --------------------------------------------------------------------------------------------

export interface PhaseMetrics {
  scrapes: number;
  scrapeRawMaxBytes: number | undefined;
  scrapeGzipMaxBytes: number | undefined;
  scrapeMedianBytes: number | undefined;
  scrapeP50Ms: number | undefined;
  scrapeP95Ms: number | undefined;
  scrapeMaxMs: number | undefined;
  scrapeColdMs: number | undefined;
  eventLoopMaxMs: number | undefined;
  /** Median over scrape intervals of the interval's p99 lag: the budgeted stall measure (ADR-0064). */
  eventLoopP99Ms: number | undefined;
  heapMaxBytes: number | undefined;
  rssMaxBytes: number | undefined;
  /** Average docker CPU% divided by the 2-CPU limit, i.e. percent of the limit. */
  cpuAvgPctOfLimit: number | undefined;
  cpuMaxPctOfLimit: number | undefined;
  cpuSamples: number;
  filteredStatsMaxBytes: number | undefined;
  filteredUpstreamsMaxBytes: number | undefined;
  filteredStatsP95Ms: number | undefined;
  filteredUpstreamsP95Ms: number | undefined;
  filteredPollP95Ms: number | undefined;
  unfilteredStatsBytes: number | undefined;
  unfilteredStatsMs: number | undefined;
  unfilteredUpstreamsBytes: number | undefined;
  unfilteredUpstreamsMs: number | undefined;
  series: SeriesCounts | undefined;
}

const CPU_LIMIT = 2;

function phaseMetrics(
  scrapesIn: Scrape[],
  polls: Poll[],
  unfiltered: Poll[],
  docker: DockerSample[],
  skipFirstScrapeForLag: boolean,
): PhaseMetrics {
  const scrapes = scrapesIn.filter((s) => s.status === 200);
  const times = scrapes.map((s) => s.ms);
  const lagScrapes = skipFirstScrapeForLag ? scrapes.slice(1) : scrapes;
  const lags = lagScrapes.flatMap((s) =>
    s.eventLoopLagMaxS === null ? [] : [s.eventLoopLagMaxS * 1000],
  );
  const lagP99s = lagScrapes.flatMap((s) =>
    s.eventLoopLagP99S === null ? [] : [s.eventLoopLagP99S * 1000],
  );
  const heaps = scrapes.flatMap((s) =>
    s.heapUsedBytes === null || s.externalBytes === null ? [] : [s.heapUsedBytes + s.externalBytes],
  );
  const rss = scrapes.flatMap((s) => (s.rssBytes === null ? [] : [s.rssBytes]));
  const okPolls = polls.filter((p) => p.status === 200);
  const stats = okPolls.filter((p) => p.endpoint === 'stats');
  const ups = okPolls.filter((p) => p.endpoint === 'upstreams');
  const p95s = [
    percentile(
      stats.map((p) => p.ms),
      0.95,
    ),
    percentile(
      ups.map((p) => p.ms),
      0.95,
    ),
  ];
  const cpu = docker.map((d) => d.cpuPct / CPU_LIMIT);
  const un = (endpoint: 'stats' | 'upstreams') =>
    unfiltered.find((p) => p.endpoint === endpoint && p.status === 200);
  return {
    scrapes: scrapes.length,
    scrapeRawMaxBytes: max(scrapes.map((s) => s.bytes)),
    scrapeGzipMaxBytes: max(scrapes.map((s) => s.gzipBytes)),
    scrapeMedianBytes: median(scrapes.map((s) => s.bytes)),
    scrapeP50Ms: percentile(times, 0.5),
    scrapeP95Ms: percentile(times, 0.95),
    scrapeMaxMs: max(times),
    scrapeColdMs: scrapes[0]?.ms,
    eventLoopMaxMs: max(lags),
    eventLoopP99Ms: median(lagP99s),
    heapMaxBytes: max(heaps),
    rssMaxBytes: max(rss),
    cpuAvgPctOfLimit: mean(cpu),
    cpuMaxPctOfLimit: max(cpu),
    cpuSamples: cpu.length,
    filteredStatsMaxBytes: max(stats.map((p) => p.bytes)),
    filteredUpstreamsMaxBytes: max(ups.map((p) => p.bytes)),
    filteredStatsP95Ms: p95s[0],
    filteredUpstreamsP95Ms: p95s[1],
    filteredPollP95Ms: max(p95s.filter((v): v is number => v !== undefined)),
    unfilteredStatsBytes: un('stats')?.bytes,
    unfilteredStatsMs: un('stats')?.ms,
    unfilteredUpstreamsBytes: un('upstreams')?.bytes,
    unfilteredUpstreamsMs: un('upstreams')?.ms,
    series: scrapes.at(-1)?.series,
  };
}

export interface RepeatMetrics {
  repeat: number;
  startupMs: number | undefined;
  idle: PhaseMetrics;
  loaded: PhaseMetrics;
}

export function repeatMetrics(r: RepeatData): RepeatMetrics {
  const p = r.phases;
  const inWindow = (from: number | undefined, to: number | undefined) => (d: { t: number }) =>
    from !== undefined && to !== undefined && d.t >= from && d.t <= to;
  const loadedFrom = p?.warmupEndAt;
  const loadedTo = p?.loadEndAt;
  return {
    repeat: r.repeat,
    startupMs: r.startupMs,
    idle: phaseMetrics(
      r.scrapes.idle,
      r.filtered.idle,
      r.unfiltered.idle,
      r.docker.filter(inWindow(p?.startedAt, p?.idleEndAt)),
      true,
    ),
    loaded: phaseMetrics(
      r.scrapes.loaded.filter(inWindow(loadedFrom, loadedTo)),
      r.filtered.loaded.filter(inWindow(loadedFrom, loadedTo)),
      r.unfiltered.loaded,
      r.docker.filter(inWindow(loadedFrom, loadedTo)),
      false,
    ),
  };
}

// ---- Budgets and checks -------------------------------------------------------------------------------------------

export interface HeapControl {
  idle?: number | undefined;
  loaded?: number | undefined;
}

export interface Budget {
  id: string;
  label: string;
  unit: string;
  phase: 'idle' | 'loaded' | 'both';
  limit: number;
  get: (m: PhaseMetrics, phase: 'idle' | 'loaded', control: HeapControl) => number | undefined;
}

export const BUDGETS: readonly Budget[] = [
  {
    id: 'scrape-raw',
    label: 'scrape size (raw, max)',
    unit: 'bytes',
    phase: 'both',
    limit: 8 * MiB,
    get: (m) => m.scrapeRawMaxBytes,
  },
  {
    id: 'scrape-gzip',
    label: 'scrape size (gzip, max)',
    unit: 'bytes',
    phase: 'both',
    limit: 1 * MiB,
    get: (m) => m.scrapeGzipMaxBytes,
  },
  {
    id: 'scrape-p95-idle',
    label: 'scrape time p95 (idle)',
    unit: 'ms',
    phase: 'idle',
    limit: 250,
    get: (m) => m.scrapeP95Ms,
  },
  {
    id: 'scrape-p95-loaded',
    label: 'scrape time p95 (loaded)',
    unit: 'ms',
    phase: 'loaded',
    limit: 500,
    get: (m) => m.scrapeP95Ms,
  },
  {
    id: 'event-loop-stall',
    label: 'event-loop lag p99 (median of scrape intervals)',
    unit: 'ms',
    phase: 'both',
    limit: 50,
    get: (m) => m.eventLoopP99Ms,
  },
  {
    id: 'heap-growth',
    label: 'heap growth vs the M = 1 control',
    unit: 'bytes',
    phase: 'both',
    limit: 64 * MiB,
    get: (m, phase, control) => {
      const base = control[phase];
      return m.heapMaxBytes === undefined || base === undefined
        ? undefined
        : Math.max(0, m.heapMaxBytes - base);
    },
  },
  {
    id: 'rss',
    label: 'gateway RSS (max)',
    unit: 'bytes',
    phase: 'both',
    limit: 256 * MiB,
    get: (m) => m.rssMaxBytes,
  },
  {
    id: 'cpu-idle',
    label: 'CPU average (idle, % of the 2-CPU limit)',
    unit: '%',
    phase: 'idle',
    limit: 5,
    get: (m) => m.cpuAvgPctOfLimit,
  },
  {
    id: 'cpu-loaded',
    label: 'CPU average (loaded, % of the 2-CPU limit)',
    unit: '%',
    phase: 'loaded',
    limit: 60,
    get: (m) => m.cpuAvgPctOfLimit,
  },
  {
    id: 'filtered-stats',
    label: 'filtered stats response (max)',
    unit: 'bytes',
    phase: 'both',
    limit: 64 * KiB,
    get: (m) => m.filteredStatsMaxBytes,
  },
  {
    id: 'filtered-upstreams',
    label: 'filtered upstreams response (max)',
    unit: 'bytes',
    phase: 'both',
    limit: 16 * KiB,
    get: (m) => m.filteredUpstreamsMaxBytes,
  },
  {
    id: 'filtered-poll-p95',
    label: 'filtered poll time p95',
    unit: 'ms',
    phase: 'both',
    limit: 50,
    get: (m) => m.filteredPollP95Ms,
  },
];

export interface Check {
  id: string;
  label: string;
  phase: 'idle' | 'loaded' | 'repeat';
  unit: string;
  budget: number | undefined;
  observed: number | undefined;
  /** observed <= 0.8 x budget (the margin), or the validity condition for validity checks */
  pass: boolean;
  /** observed <= budget, ignoring the margin (informational) */
  withinBudget: boolean | undefined;
  reason: string | undefined;
}

function budgetCheck(b: Budget, phase: 'idle' | 'loaded', observed: number | undefined): Check {
  if (observed === undefined) {
    return {
      id: b.id,
      label: b.label,
      phase,
      unit: b.unit,
      budget: b.limit,
      observed,
      pass: false,
      withinBudget: undefined,
      reason: 'missing data',
    };
  }
  return {
    id: b.id,
    label: b.label,
    phase,
    unit: b.unit,
    budget: b.limit,
    observed,
    pass: observed <= MARGIN * b.limit,
    withinBudget: observed <= b.limit,
    reason: undefined,
  };
}

const validity = (
  id: string,
  label: string,
  phase: Check['phase'],
  pass: boolean,
  reason?: string,
): Check => ({
  id,
  label,
  phase,
  unit: '',
  budget: undefined,
  observed: undefined,
  pass,
  withinBudget: undefined,
  reason: pass ? undefined : (reason ?? 'failed'),
});

/** Is the evidence itself trustworthy? Missing or failed collection means the repeat fails. */
export function validityChecks(r: RepeatData, m: RepeatMetrics): Check[] {
  const checks: Check[] = [];
  const p = r.phases;
  checks.push(
    validity(
      'phases',
      'phase timestamps recorded',
      'repeat',
      p !== undefined,
      'phases.json missing',
    ),
  );
  if (p !== undefined) {
    const idleExpected = Math.floor((p.idleEndAt - p.readyAt) / 5000);
    const idleOk = m.idle.scrapes >= Math.max(2, Math.floor(idleExpected / 2));
    checks.push(
      validity(
        'scrapes-idle',
        'idle scrapes collected (>= half of those expected, >= 2)',
        'idle',
        idleOk,
        `${String(m.idle.scrapes)} of about ${String(idleExpected)}`,
      ),
    );
    const loadedExpected = Math.floor((p.loadEndAt - p.warmupEndAt) / 5000);
    const loadedOk = m.loaded.scrapes >= Math.max(2, Math.floor(loadedExpected / 2));
    checks.push(
      validity(
        'scrapes-loaded',
        'loaded scrapes collected (>= half of those expected, >= 2)',
        'loaded',
        loadedOk,
        `${String(m.loaded.scrapes)} of about ${String(loadedExpected)}`,
      ),
    );
  }
  const nonOk = (list: { status: number }[]) => list.filter((x) => x.status !== 200).length;
  checks.push(
    validity(
      'responses-ok',
      'every scrape and poll answered 200',
      'repeat',
      nonOk(r.scrapes.idle) +
        nonOk(r.scrapes.loaded) +
        nonOk(r.filtered.idle) +
        nonOk(r.filtered.loaded) ===
        0,
      'a scrape or poll failed',
    ),
  );
  checks.push(
    validity(
      'docker-idle',
      'docker stats sampled (idle, >= 3)',
      'idle',
      m.idle.cpuSamples >= 3,
      `${String(m.idle.cpuSamples)} samples`,
    ),
  );
  checks.push(
    validity(
      'docker-loaded',
      'docker stats sampled (loaded, >= 3)',
      'loaded',
      m.loaded.cpuSamples >= 3,
      `${String(m.loaded.cpuSamples)} samples`,
    ),
  );
  const un = (list: Poll[]) => list.filter((x) => x.status === 200).length >= 2;
  checks.push(
    validity(
      'unfiltered',
      'unfiltered stats and upstreams fetched once per phase',
      'repeat',
      un(r.unfiltered.idle) && un(r.unfiltered.loaded),
      'unfiltered sizes missing',
    ),
  );
  const l = r.load;
  if (l === undefined) {
    checks.push(
      validity('load', 'workload summary present', 'loaded', false, 'load.summary.json missing'),
    );
  } else {
    const offered = l.offeredRps * l.measureS;
    checks.push(
      validity(
        'load-delivered',
        'workload delivered >= 95 % of the offered requests',
        'loaded',
        l.sentInMeasure >= 0.95 * offered && l.completedInMeasure >= 0.95 * l.sentInMeasure,
        `sent ${String(l.sentInMeasure)} of ${String(offered)}, completed ${String(l.completedInMeasure)}`,
      ),
    );
    const bad = Object.entries(l.byStatus).filter(
      ([status]) => status !== '200' && status !== '429',
    );
    checks.push(
      validity(
        'load-clean',
        'workload saw only 200 and 429 (no 5xx, errors or auth failures)',
        'loaded',
        bad.length === 0,
        bad.map(([s, n]) => `${s}: ${String(n)}`).join(', '),
      ),
    );
  }
  return checks;
}

export interface RepeatResult {
  repeat: number;
  metrics: RepeatMetrics;
  checks: Check[];
  pass: boolean;
}
export interface SetsResult {
  m: number;
  routes: number;
  upstreams: number;
  targets: number;
  repeats: RepeatResult[];
  complete: boolean;
  pass: boolean;
  /** median across repeats, for the matrix table */
  median: {
    idle: Partial<PhaseMetrics>;
    loaded: Partial<PhaseMetrics>;
    startupMs: number | undefined;
  };
}

const NUMERIC_KEYS: (keyof PhaseMetrics)[] = [
  'scrapeRawMaxBytes',
  'scrapeGzipMaxBytes',
  'scrapeMedianBytes',
  'scrapeP50Ms',
  'scrapeP95Ms',
  'scrapeMaxMs',
  'scrapeColdMs',
  'eventLoopMaxMs',
  'eventLoopP99Ms',
  'heapMaxBytes',
  'rssMaxBytes',
  'cpuAvgPctOfLimit',
  'cpuMaxPctOfLimit',
  'filteredStatsMaxBytes',
  'filteredUpstreamsMaxBytes',
  'filteredPollP95Ms',
  'unfilteredStatsBytes',
  'unfilteredStatsMs',
  'unfilteredUpstreamsBytes',
  'unfilteredUpstreamsMs',
];

function medianPhase(list: PhaseMetrics[]): Partial<PhaseMetrics> {
  const out: Partial<PhaseMetrics> = {};
  for (const key of NUMERIC_KEYS) {
    const value = median(list.map((m) => m[key] as number | undefined));
    if (value !== undefined) (out as Record<string, unknown>)[key] = value;
  }
  const series = list.at(-1)?.series;
  if (series !== undefined) out.series = series;
  return out;
}

export function evaluateRun(run: RunData): SetsResult[] {
  const all = run.sets.map((s) => ({ s, metrics: s.repeats.map(repeatMetrics) }));
  // The M = 1 control for heap growth: the median across its repeats, per phase. Absent control -> growth is missing -> fail.
  const control1 = all.find((x) => x.s.m === 1);
  const control = {
    ...(control1 === undefined
      ? {}
      : { idle: median(control1.metrics.map((m) => m.idle.heapMaxBytes)) }),
    ...(control1 === undefined
      ? {}
      : { loaded: median(control1.metrics.map((m) => m.loaded.heapMaxBytes)) }),
  };

  return all.map(({ s, metrics }) => {
    const repeats: RepeatResult[] = s.repeats.map((r, i) => {
      const m = metrics[i];
      if (m === undefined) throw new Error('unreachable');
      const checks: Check[] = [];
      for (const b of BUDGETS) {
        if (b.phase !== 'loaded')
          checks.push(
            budgetCheck(
              b,
              'idle',
              b.get(m.idle, 'idle', s.m === 1 ? { idle: m.idle.heapMaxBytes } : control),
            ),
          );
        if (b.phase !== 'idle')
          checks.push(
            budgetCheck(
              b,
              'loaded',
              b.get(m.loaded, 'loaded', s.m === 1 ? { loaded: m.loaded.heapMaxBytes } : control),
            ),
          );
      }
      checks.push(...validityChecks(r, m));
      return { repeat: r.repeat, metrics: m, checks, pass: checks.every((c) => c.pass) };
    });
    const complete = repeats.length >= REQUIRED_REPEATS;
    return {
      m: s.m,
      routes: s.routes,
      upstreams: s.upstreams,
      targets: s.targets,
      repeats,
      complete,
      pass: complete && repeats.every((r) => r.pass),
      median: {
        idle: medianPhase(metrics.map((m) => m.idle)),
        loaded: medianPhase(metrics.map((m) => m.loaded)),
        startupMs: median(metrics.map((m) => m.startupMs)),
      },
    };
  });
}

// ---- Verdict ------------------------------------------------------------------------------------------------------

export type Verdict =
  | { status: 'GO'; m: number; reason: string }
  | { status: 'NO-GO'; m: 0; reason: string }
  | { status: 'INCOMPLETE'; m: 0; reason: string };

export function computeVerdict(results: readonly SetsResult[], smoke: boolean): Verdict {
  if (smoke) {
    return {
      status: 'INCOMPLETE',
      m: 0,
      reason: 'smoke run: validates the pipeline only and never yields GO or NO-GO',
    };
  }
  const missing = VERDICT_SETS.filter((m) => !(results.find((r) => r.m === m)?.complete ?? false));
  if (missing.length > 0) {
    return {
      status: 'INCOMPLETE',
      m: 0,
      reason: `not fully measured (3 repeats): M = ${missing.join(', ')}`,
    };
  }
  for (const m of VERDICT_SETS) {
    if (results.find((r) => r.m === m)?.pass === true) {
      return {
        status: 'GO',
        m,
        reason: `M = ${String(m)} is the largest configuration meeting every budget with the 20 % margin in all 3 repeats`,
      };
    }
  }
  return {
    status: 'NO-GO',
    m: 0,
    reason:
      'M = 12 fails a budget (or its margin): stop and re-plan (LIVE_DEMO_ARCHITECTURE.md section 4d)',
  };
}

// ---- Loading raw files --------------------------------------------------------------------------------------------

async function readJsonl<T>(path: string): Promise<T[]> {
  if (!existsSync(path)) return [];
  const rows: T[] = [];
  for (const line of (await readFile(path, 'utf8')).split('\n')) {
    if (line.trim() === '') continue;
    try {
      rows.push(JSON.parse(line) as T);
    } catch {
      // a torn last line is dropped, never repaired
    }
  }
  return rows;
}
async function readJson<T>(path: string): Promise<T | undefined> {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

export async function loadRun(dir: string): Promise<RunData> {
  const meta = (await readJson<RunMeta>(join(dir, 'meta.json'))) ?? { smoke: true };
  const entries = (await readdir(dir))
    .filter((e) => /^M\d+$/.test(e))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const sets: SetsData[] = [];
  for (const entry of entries) {
    const m = Number(entry.slice(1));
    const manifest = await readJson<{
      sets: { routes: string[]; upstreams: string[]; targets: unknown[] }[];
    }>(join(dir, entry, 'config', 'manifest.sandbox.json'));
    const manifestSets = manifest?.sets ?? [];
    const repeatDirs = (await readdir(join(dir, entry)))
      .filter((e) => /^r\d+$/.test(e))
      .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    const repeats: RepeatData[] = [];
    for (const rd of repeatDirs) {
      const base = join(dir, entry, rd);
      const docker = (await readFile(join(base, 'docker.stats.jsonl'), 'utf8').catch(() => ''))
        .split('\n')
        .map(parseDockerLine)
        .filter((d): d is DockerSample => d !== undefined);
      repeats.push({
        repeat: Number(rd.slice(1)),
        startupMs: (await readJson<{ startupMs: number }>(join(base, 'startup.json')))?.startupMs,
        phases: await readJson<Phases>(join(base, 'phases.json')),
        scrapes: {
          idle: await readJsonl<Scrape>(join(base, 'idle.scrapes.jsonl')),
          loaded: await readJsonl<Scrape>(join(base, 'loaded.scrapes.jsonl')),
        },
        filtered: {
          idle: await readJsonl<Poll>(join(base, 'idle.filtered.jsonl')),
          loaded: await readJsonl<Poll>(join(base, 'loaded.filtered.jsonl')),
        },
        unfiltered: {
          idle: (await readJson<Poll[]>(join(base, 'idle.unfiltered.json'))) ?? [],
          loaded: (await readJson<Poll[]>(join(base, 'loaded.unfiltered.json'))) ?? [],
        },
        docker,
        load: await readJson<LoadSummary>(join(base, 'load.summary.json')),
      });
    }
    sets.push({
      m,
      routes: manifestSets.reduce((n, s) => n + s.routes.length, 0),
      upstreams: manifestSets.reduce((n, s) => n + s.upstreams.length, 0),
      targets: manifestSets.reduce((n, s) => n + s.targets.length, 0),
      repeats,
    });
  }
  return { runId: basename(dir).replace(/^pool-matrix-/, ''), meta, sets };
}

// ---- Rendering ----------------------------------------------------------------------------------------------------

const fmt = (v: number | undefined, digits = 1): string =>
  v === undefined ? 'n/a' : v.toFixed(digits);
const mib = (v: number | undefined): string => (v === undefined ? 'n/a' : (v / MiB).toFixed(2));
const kib = (v: number | undefined): string => (v === undefined ? 'n/a' : (v / KiB).toFixed(1));
const table = (head: string[], rows: string[][]): string =>
  [
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ].join('\n');

const bytesText = (v: number): string => (Math.abs(v) >= MiB ? `${mib(v)} MiB` : `${kib(v)} KiB`);

function value(c: Check): string {
  if (c.observed === undefined) return `n/a (${c.reason ?? 'missing'})`;
  const shown = c.unit === 'bytes' ? bytesText(c.observed) : `${fmt(c.observed)} ${c.unit}`;
  return `${shown} ${c.pass ? 'PASS' : 'FAIL'}`;
}

export function renderReport(run: RunData, results: SetsResult[], verdict: Verdict): string {
  const lines: string[] = [];
  const smoke = run.meta.smoke;
  lines.push(`# Pool-sizing matrix${smoke ? ' (SMOKE RUN, NOT A RESULT)' : ''}: ${run.runId}`, '');
  if (smoke) {
    lines.push(
      '> **This is a smoke run.** It exercises the pipeline with shortened durations or a partial matrix. Its numbers are not',
      '> measurements of the pool design, must not be quoted, and never produce a GO or NO-GO verdict.',
      '',
    );
  }
  lines.push(
    'Generated by `scripts/pool-matrix-report.ts` from the raw files of one `scripts/pool-matrix.sh` run. Every number below',
    'comes from those files; a value that could not be derived is `n/a` and a budget with missing input fails. Local',
    'measurements on one machine: not a production capacity claim, and the matrix is re-run on the chosen Linux host before',
    'launch.',
    '',
    '## Verdict',
    '',
    `**${verdict.status}${verdict.status === 'GO' ? `: M = ${String(verdict.m)}` : ''}.** ${verdict.reason}`,
    '',
    'Rule (fixed before measuring): a budget passes with a 20 % margin (observed <= 0.8 x budget); M passes if it has 3 repeats',
    'and every check (idle checks in the idle phase, loaded checks in the loaded phase, plus workload validity) passes in all',
    'of them; the verdict is the largest passing M among 48, 24, 12, NO-GO if 12 fails, INCOMPLETE if any of them is not fully',
    'measured. Event-loop lag budget = median over scrapes of `eventloop_lag_p99` (each gauge covers the interval since the',
    'previous scrape); the interval maximum is shown but not budgeted. The first scrape of the idle phase is excluded.',
    '',
    '## Environment',
    '',
    '```json',
    JSON.stringify(
      {
        host: run.meta.host,
        docker: run.meta.docker,
        limits: run.meta.limits,
        versions: run.meta.versions,
        git: run.meta.git,
        workload: run.meta.workload,
      },
      null,
      2,
    ),
    '```',
    '',
    '## Matrix (median of repeats; per-repeat values are in the budget tables)',
    '',
  );
  const med = (
    r: SetsResult,
    phase: 'idle' | 'loaded',
    key: keyof PhaseMetrics,
  ): number | undefined => r.median[phase][key] as number | undefined;
  lines.push(
    table(
      [
        'M sets',
        'routes',
        'upstreams',
        'targets',
        'series (loaded: total / route / upstream / target / unscoped)',
        'scrape raw max MiB idle / loaded',
        'scrape gzip max KiB idle / loaded',
        'scrape ms p50 / p95 / max / cold (loaded)',
        'heap max MiB idle / loaded',
        'RSS max MiB loaded',
        'CPU % of limit avg idle / loaded',
        'event-loop max ms idle / loaded',
        'startup ms',
      ],
      results.map((r) => {
        const s = r.median.loaded.series;
        return [
          String(r.m),
          String(r.routes),
          String(r.upstreams),
          String(r.targets),
          s === undefined
            ? 'n/a'
            : `${String(s.total)} / ${String(s.route)} / ${String(s.upstream)} / ${String(s.target)} / ${String(s.unscoped)}`,
          `${mib(med(r, 'idle', 'scrapeRawMaxBytes'))} / ${mib(med(r, 'loaded', 'scrapeRawMaxBytes'))}`,
          `${kib(med(r, 'idle', 'scrapeGzipMaxBytes'))} / ${kib(med(r, 'loaded', 'scrapeGzipMaxBytes'))}`,
          `${fmt(med(r, 'loaded', 'scrapeP50Ms'))} / ${fmt(med(r, 'loaded', 'scrapeP95Ms'))} / ${fmt(med(r, 'loaded', 'scrapeMaxMs'))} / ${fmt(med(r, 'loaded', 'scrapeColdMs'))}`,
          `${mib(med(r, 'idle', 'heapMaxBytes'))} / ${mib(med(r, 'loaded', 'heapMaxBytes'))}`,
          mib(med(r, 'loaded', 'rssMaxBytes')),
          `${fmt(med(r, 'idle', 'cpuAvgPctOfLimit'))} / ${fmt(med(r, 'loaded', 'cpuAvgPctOfLimit'))}`,
          `${fmt(med(r, 'idle', 'eventLoopMaxMs'))} / ${fmt(med(r, 'loaded', 'eventLoopMaxMs'))}`,
          fmt(r.median.startupMs, 0),
        ];
      }),
    ),
    '',
    '### Admin responses (median of repeats, loaded phase)',
    '',
    table(
      [
        'M sets',
        'unfiltered stats KiB / ms',
        'unfiltered upstreams KiB / ms',
        'filtered stats max KiB',
        'filtered upstreams max KiB',
        'filtered poll p95 ms',
      ],
      results.map((r) => [
        String(r.m),
        `${kib(med(r, 'loaded', 'unfilteredStatsBytes'))} / ${fmt(med(r, 'loaded', 'unfilteredStatsMs'))}`,
        `${kib(med(r, 'loaded', 'unfilteredUpstreamsBytes'))} / ${fmt(med(r, 'loaded', 'unfilteredUpstreamsMs'))}`,
        kib(med(r, 'loaded', 'filteredStatsMaxBytes')),
        kib(med(r, 'loaded', 'filteredUpstreamsMaxBytes')),
        fmt(med(r, 'loaded', 'filteredPollP95Ms')),
      ]),
    ),
    '',
    '## Budgets per repeat',
    '',
  );
  for (const r of results) {
    lines.push(
      `### M = ${String(r.m)}: ${r.pass ? 'PASS' : r.complete ? 'FAIL' : `NOT COMPLETE (${String(r.repeats.length)} of ${String(REQUIRED_REPEATS)} repeats)`}`,
      '',
    );
    const ids = [...new Set(r.repeats.flatMap((x) => x.checks.map((c) => `${c.id}|${c.phase}`)))];
    lines.push(
      table(
        ['check', 'phase', 'budget', ...r.repeats.map((x) => `repeat ${String(x.repeat)}`)],
        ids.map((key) => {
          const first = r.repeats[0]?.checks.find((c) => `${c.id}|${c.phase}` === key);
          const budget =
            first?.budget === undefined
              ? ''
              : first.unit === 'bytes'
                ? `${bytesText(first.budget)} (x 0.8)`
                : `${fmt(first.budget, 0)} ${first.unit} (x 0.8)`;
          return [
            first?.label ?? key,
            first?.phase ?? '',
            budget,
            ...r.repeats.map((x) => {
              const c = x.checks.find((k) => `${k.id}|${k.phase}` === key);
              if (c === undefined) return 'n/a';
              return c.budget === undefined
                ? c.pass
                  ? 'OK'
                  : `FAIL (${c.reason ?? ''})`
                : value(c);
            }),
          ];
        }),
      ),
      '',
    );
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  const dir = process.argv[2];
  if (dir === undefined) throw new Error('usage: node scripts/pool-matrix-report.ts <run-dir>');
  const run = await loadRun(dir);
  const results = evaluateRun(run);
  const verdict = computeVerdict(results, run.meta.smoke);
  const out = 'benchmarks/reports';
  await mkdir(out, { recursive: true });
  const stem = `${run.runId}-pool-matrix${run.meta.smoke ? '-SMOKE' : ''}`;
  await writeFile(join(out, `${stem}.md`), `${renderReport(run, results, verdict)}\n`);
  await writeFile(
    join(out, `${stem}.json`),
    `${JSON.stringify({ runId: run.runId, smoke: run.meta.smoke, verdict, meta: run.meta, results }, null, 2)}\n`,
  );
  console.log(`report: ${join(out, `${stem}.md`)}`);
  console.log(
    `verdict: ${verdict.status}${verdict.status === 'GO' ? ` (M = ${String(verdict.m)})` : ''}: ${verdict.reason}`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
