import { describe, expect, it } from 'vitest';
import {
  aggregate,
  judgeSoak,
  parseSoakMetrics,
  spread,
  type RunReport,
  type SoakSample,
} from './linux-aggregate.ts';

const run = (id: string, rps: number, p99 = 10, pass = true): RunReport => ({
  runId: id,
  host: { cpuModel: 'cpu', logicalCpus: 4, os: 'linux' },
  scenarios: [
    {
      name: 'k1-r500',
      achievedRps: rps,
      latencyMs: { med: 1, p99 },
      serverErrorPct: 0,
      gates: [{ name: 'g', pass }],
    },
  ],
});

describe('spread', () => {
  it('min, median, max and the spread relative to the median', () => {
    expect(spread([90, 100, 110])).toEqual({ min: 90, median: 100, max: 110, spreadPct: 20 });
    expect(spread([1, 2, 3, 4]).median).toBe(2.5);
  });
  it('refuses a missing value', () => {
    expect(() => spread([1, Number.NaN])).toThrow('missing');
    expect(() => spread([])).toThrow();
  });
});

describe('aggregate', () => {
  it('builds a labelled table from three repeats', () => {
    const md = aggregate('Linux runner', [run('a', 90), run('b', 100), run('c', 110)]);
    expect(md).toContain('GitHub-hosted runner');
    expect(md).toContain('| k1-r500 | 90.0 / 100.0 / 110.0 | 20.0 |');
  });
  it('needs three repeats, equal scenario sets and passing gates', () => {
    expect(() => aggregate('x', [run('a', 1), run('b', 1)])).toThrow('3 repeats');
    expect(() => aggregate('x', [run('a', 1), run('b', 1), run('c', 1, 10, false)])).toThrow(
      'failed gates',
    );
    const other = run('c', 1);
    other.scenarios = other.scenarios.map((s) => ({ ...s, name: 'other' }));
    expect(() => aggregate('x', [run('a', 1), run('b', 1), other])).toThrow('same scenarios');
  });
});

describe('judgeSoak', () => {
  const series = (late: number): SoakSample[] =>
    Array.from({ length: 121 }, (_, i) => ({
      tSec: i * 30,
      heapUsed: i * 30 >= 3000 ? late : 100,
      rss: 200,
    }));
  it('passes a flat series and fails growth above 110 %', () => {
    expect(judgeSoak(series(100)).ok).toBe(true);
    const grown = judgeSoak(series(120));
    expect(grown.ok).toBe(false);
    expect(grown.detail).toContain('investigate a leak');
  });
  it('refuses a soak shorter than 20 minutes', () => {
    expect(() => judgeSoak(series(100).slice(0, 30))).toThrow('20 minutes');
  });
});

describe('parseSoakMetrics', () => {
  it('reads heap and RSS from scraped Prometheus text', () => {
    const text =
      'pulsegate_nodejs_heap_size_used_bytes 123\npulsegate_process_resident_memory_bytes 456\n';
    const line = JSON.stringify({ t: 1, metrics: text });
    expect(parseSoakMetrics(line)).toEqual([{ tSec: 1, heapUsed: 123, rss: 456 }]);
    expect(() => parseSoakMetrics(JSON.stringify({ t: 1, metrics: 'x 1' }))).toThrow('missing');
  });
});
