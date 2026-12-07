/**
 * Aggregates repeated runs into a labelled report with variance (ADR-0055), and judges soak drift.
 *   node scripts/linux-aggregate.ts <report.json> <report.json> ... > benchmarks/reports/linux/<label>.md
 * Inputs are the per-run report JSON files written by scripts/bench-report.ts. Numbers come only from them; a scenario that
 * is missing from any repeat, or has a failed gate, makes the aggregation refuse to produce a report.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export interface RunScenario {
  name: string;
  achievedRps: number;
  latencyMs: { med: number; p99: number };
  serverErrorPct: number;
  gates: { name: string; pass: boolean }[];
}
export interface RunReport {
  runId: string;
  host: { cpuModel: string; logicalCpus: number; os: string };
  scenarios: RunScenario[];
}

export interface Spread {
  min: number;
  median: number;
  max: number;
  /** (max − min) / median, as a percentage. */
  spreadPct: number;
}

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('unexpected missing value');
  return value;
}

export function spread(values: readonly number[]): Spread {
  if (values.length === 0 || values.some((v) => !Number.isFinite(v))) {
    throw new Error('refusing to aggregate a missing or non-finite value');
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? must(sorted[mid]) : (must(sorted[mid - 1]) + must(sorted[mid])) / 2;
  const min = must(sorted[0]);
  const max = must(sorted.at(-1));
  return { min, median, max, spreadPct: median === 0 ? 0 : ((max - min) / median) * 100 };
}

export function median(values: readonly number[]): number {
  return spread(values).median;
}

/** Heap/RSS samples (bytes) over time, in order. Pre-registered soak criteria (a) and (b). */
export interface SoakSample {
  tSec: number;
  heapUsed: number;
  rss: number;
}

export interface SoakVerdict {
  ok: boolean;
  heapRatio: number;
  rssRatio: number;
  detail: string;
}

/** Last 10 minutes' median must be ≤ 110 % of the median of minutes 10-20. Needs at least 20 minutes of samples. */
export function judgeSoak(samples: readonly SoakSample[]): SoakVerdict {
  const start = samples[0]?.tSec;
  const end = samples.at(-1)?.tSec;
  if (start === undefined || end === undefined || end - start < 20 * 60) {
    throw new Error('a soak verdict needs at least 20 minutes of samples');
  }
  const within = (from: number, to: number) =>
    samples.filter((s) => s.tSec - start >= from * 60 && s.tSec - start < to * 60);
  const early = within(10, 20);
  const late = samples.filter((s) => s.tSec >= end - 10 * 60);
  const ratio = (pick: (s: SoakSample) => number) =>
    median(late.map(pick)) / median(early.map(pick));
  const heapRatio = ratio((s) => s.heapUsed);
  const rssRatio = ratio((s) => s.rss);
  const ok = heapRatio <= 1.1 && rssRatio <= 1.1;
  return {
    ok,
    heapRatio,
    rssRatio,
    detail: ok
      ? 'within 110 % of minutes 10-20'
      : 'above 110 %: investigate a leak (this is not a pass)',
  };
}

export function aggregate(label: string, runs: readonly RunReport[]): string {
  if (runs.length < 3) throw new Error('the Linux claim needs at least 3 repeats (ADR-0055)');
  const first = must(runs[0]);
  const names = first.scenarios.map((s) => s.name);
  for (const run of runs) {
    const have = run.scenarios.map((s) => s.name);
    if (have.length !== names.length || names.some((n) => !have.includes(n))) {
      throw new Error(`run ${run.runId} does not have the same scenarios as ${first.runId}`);
    }
    const failed = run.scenarios.flatMap((s) =>
      s.gates.filter((g) => !g.pass).map((g) => `${s.name}: ${g.name}`),
    );
    if (failed.length > 0)
      throw new Error(`run ${run.runId} has failed gates: ${failed.join('; ')}`);
  }
  const lines = [
    `# ${label}`,
    '',
    `Aggregate of ${String(runs.length)} repeats on a GitHub-hosted runner (shared, noisy; ADR-0055, an exception to ADR-0046's "no CI numbers").`,
    'Every number is min / median / max across repeats of values the per-run generator measured. Informational: only the correctness gates pass or fail.',
    '',
    `Runs: ${runs.map((r) => r.runId).join(', ')}`,
    `Host: ${first.host.cpuModel} (${String(first.host.logicalCpus)} logical CPUs), ${first.host.os}`,
    '',
    '| scenario | achieved rps min / median / max | spread % | p99 ms min / median / max | server error % max |',
    '|---|---|---|---|---|',
  ];
  const f = (n: number) => n.toFixed(1);
  for (const name of names) {
    const per = runs.map((r) => must(r.scenarios.find((s) => s.name === name)));
    const rps = spread(per.map((s) => s.achievedRps));
    const p99 = spread(per.map((s) => s.latencyMs.p99));
    const errs = spread(per.map((s) => s.serverErrorPct));
    lines.push(
      `| ${name} | ${f(rps.min)} / ${f(rps.median)} / ${f(rps.max)} | ${f(rps.spreadPct)} | ${f(p99.min)} / ${f(p99.median)} / ${f(p99.max)} | ${f(errs.max)} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** Parses soak.metrics.jsonl lines ({t, metrics: <prometheus text>}) into heap/RSS samples. */
export function parseSoakMetrics(text: string): SoakSample[] {
  const value = (body: string, name: string): number => {
    const m = new RegExp(`^${name}(?:\\{[^}]*\\})?\\s+(\\S+)`, 'm').exec(body);
    if (m?.[1] === undefined) throw new Error(`metric ${name} missing from a soak sample`);
    return Number(m[1]);
  };
  return text
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((line) => {
      const { t, metrics } = JSON.parse(line) as { t: number; metrics: string };
      return {
        tSec: t,
        heapUsed: value(metrics, 'pulsegate_nodejs_heap_size_used_bytes'),
        rss: value(metrics, 'pulsegate_process_resident_memory_bytes'),
      };
    });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [label, ...files] = process.argv.slice(2);
  if (label === undefined || files.length === 0) {
    throw new Error('usage: node scripts/linux-aggregate.ts <label> <report.json>...');
  }
  const runs = files.map((f) => JSON.parse(readFileSync(f, 'utf8')) as RunReport);
  process.stdout.write(aggregate(label, runs));
}
