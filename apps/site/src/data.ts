/**
 * Benchmark figures, read at build time from committed reports (ADR-0046, ADR-0061). Nothing on the site is typed in by
 * hand: a figure that is not in a report's JSON is not shown.
 */
import overheadReport from '../../../benchmarks/reports/20261024T105735Z-apple-m5-full.json';
import before from '../../../benchmarks/reports/20261025T055806Z-apple-m5-full.json';
import after from '../../../benchmarks/reports/20261031T052933Z-apple-m5-full.json';

interface Scenario {
  name: string;
  offered: string;
  latencyMs: { med: number; p99: number };
  serverErrorPct: number;
  gates: { name: string; evidence: string }[];
}
interface Report {
  runId: string;
  host: { cpuModel: string; os: string };
  scenarios: Scenario[];
}

function scenario(report: Report, name: string): Scenario {
  const found = report.scenarios.find((s) => s.name === name);
  if (found === undefined) throw new Error(`${report.runId} has no scenario ${name}`);
  return found;
}

/** Calls the mock upstream counted, from the report's own correctness gate. */
function upstreamCalls(report: Report, name: string): number {
  const gate = scenario(report, name).gates.find((g) => g.name.startsWith('k6 MISS = upstream'));
  const calls = /mock = (\d+)/.exec(gate?.evidence ?? '')?.[1];
  if (calls === undefined) throw new Error(`${report.runId} ${name}: no upstream call count`);
  return Number(calls);
}

const ms = (value: number): string => value.toFixed(2);

export const environment = (report: Report): string =>
  `Report ${report.runId}: ${report.host.cpuModel}, ${report.host.os}, Docker Desktop, gateway limited to ` +
  `2 CPUs / 512 MiB, mock upstreams. Local single run, not a production claim.`;

const latencyRow = (name: string, label: string): string[] => {
  const s = scenario(overheadReport, name);
  return [label, s.offered, ms(s.latencyMs.med), ms(s.latencyMs.p99), String(s.serverErrorPct)];
};

export interface Table {
  title: string;
  source: string;
  head: string[];
  rows: string[][];
}

export const tables: Table[] = [
  {
    title: 'Direct to the upstream versus through the gateway',
    source: environment(overheadReport),
    head: ['Path', 'Load', 'p50 ms', 'p99 ms', 'Server errors %'],
    rows: [250, 500, 1000].flatMap((rate) => [
      latencyRow(`k0-r${String(rate)}`, 'Direct'),
      latencyRow(`k1-r${String(rate)}`, 'Gateway'),
    ]),
  },
  {
    title: 'Cache hit path',
    source: environment(overheadReport),
    head: ['Path', 'Load', 'p50 ms', 'p99 ms', 'Server errors %'],
    rows: [latencyRow('k4-cache', 'Gateway, cached')],
  },
  {
    title: 'Upstream calls with and without request coalescing',
    source: `Before: ${environment(before)} After: ${environment(after)}`,
    head: ['Scenario', 'Load', 'Calls before', 'Calls after'],
    rows: ['q13-burst-n50-r1', 'q13-burst-n200-r1', 'q13-herd'].map((name) => [
      name,
      scenario(after, name).offered,
      String(upstreamCalls(before, name)),
      String(upstreamCalls(after, name)),
    ]),
  },
];
