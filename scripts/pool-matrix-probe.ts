/**
 * Probe for one phase of a pool-matrix repeat (LIVE_DEMO_ARCHITECTURE.md section 4d). For `--duration` seconds it
 *   - scrapes the operations `/metrics` every 5 s: time, raw and gzip size, series counts by scope, event-loop lag, heap, RSS;
 *   - polls the FILTERED admin endpoints every 2 s (`stats?routes=<5 ids>`, `upstreams?ids=<2 ids>` of the first set);
 *   - once, at the midpoint (or `--unfiltered-at` seconds), fetches the UNFILTERED `stats` and `upstreams`.
 * Everything is appended as JSON lines under `--out-prefix`; this script computes nothing about budgets.
 *
 *   node scripts/pool-matrix-probe.ts --phase idle --duration 300 --manifest <file> --out-prefix <dir>/idle
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';

const SCRAPE_EVERY_MS = 5000;
const POLL_EVERY_MS = 2000;

export interface SeriesCounts {
  total: number;
  route: number;
  upstream: number;
  target: number;
  unscoped: number;
}

/** Sample lines of a Prometheus text body, classified by the narrowest id label they carry. */
export function countSeries(body: string): SeriesCounts {
  const counts: SeriesCounts = { total: 0, route: 0, upstream: 0, target: 0, unscoped: 0 };
  for (const line of body.split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    counts.total++;
    if (line.includes('target="')) counts.target++;
    else if (line.includes('upstream="')) counts.upstream++;
    else if (line.includes('route="')) counts.route++;
    else counts.unscoped++;
  }
  return counts;
}

export function metricValue(body: string, name: string): number | null {
  for (const line of body.split('\n')) {
    if (!line.startsWith(name)) continue;
    const rest = line.slice(name.length);
    if (!rest.startsWith(' ') && !rest.startsWith('{')) continue;
    const value = Number(line.split(' ').at(-1));
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

async function timed(url: string, headers: Record<string, string> = {}) {
  const started = performance.now();
  try {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
    const buffer = Buffer.from(await response.arrayBuffer());
    return { ms: performance.now() - started, status: response.status, buffer };
  } catch {
    return { ms: performance.now() - started, status: 0, buffer: Buffer.alloc(0) };
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      phase: { type: 'string' },
      duration: { type: 'string' },
      manifest: { type: 'string' },
      'out-prefix': { type: 'string' },
      ops: { type: 'string', default: 'http://127.0.0.1:19091' },
      admin: { type: 'string', default: 'http://127.0.0.1:19090' },
      token: { type: 'string', default: 'pulsegate-pool-matrix-token-not-a-secret' },
      'unfiltered-at': { type: 'string' },
    },
  });
  if (
    values.phase === undefined ||
    values.duration === undefined ||
    values.manifest === undefined ||
    values['out-prefix'] === undefined
  ) {
    throw new Error('usage: --phase --duration --manifest --out-prefix');
  }
  const prefix = values['out-prefix'];
  const durationMs = Number(values.duration) * 1000;
  const manifest = JSON.parse(readFileSync(values.manifest, 'utf8')) as {
    sets: { routes: string[]; upstreams: string[] }[];
  };
  const first = manifest.sets[0];
  if (first === undefined) throw new Error('manifest has no sets');
  const auth = { authorization: `Bearer ${values.token}` };
  const statsUrl = `${values.admin}/admin/api/stats?routes=${first.routes.join(',')}&buckets=1`;
  const upstreamsUrl = `${values.admin}/admin/api/upstreams?ids=${first.upstreams.join(',')}&buckets=1`;
  const scrapesFile = `${prefix}.scrapes.jsonl`;
  const filteredFile = `${prefix}.filtered.jsonl`;
  writeFileSync(scrapesFile, '');
  writeFileSync(filteredFile, '');

  const started = performance.now();
  const inFlight = new Set<Promise<void>>();
  const track = (work: Promise<void>): void => {
    inFlight.add(work);
    void work.finally(() => inFlight.delete(work));
  };

  const scrape = async (): Promise<void> => {
    const t = Date.now();
    const r = await timed(`${values.ops}/metrics`);
    const body = r.buffer.toString('utf8');
    const row = {
      t,
      ms: r.ms,
      status: r.status,
      bytes: r.buffer.length,
      gzipBytes: gzipSync(r.buffer).length,
      series: countSeries(body),
      eventLoopLagMaxS: metricValue(body, 'pulsegate_nodejs_eventloop_lag_max_seconds'),
      eventLoopLagP99S: metricValue(body, 'pulsegate_nodejs_eventloop_lag_p99_seconds'),
      heapUsedBytes: metricValue(body, 'pulsegate_nodejs_heap_size_used_bytes'),
      externalBytes: metricValue(body, 'pulsegate_nodejs_external_memory_bytes'),
      rssBytes: metricValue(body, 'pulsegate_process_resident_memory_bytes'),
    };
    appendFileSync(scrapesFile, `${JSON.stringify(row)}\n`);
  };
  const poll = async (): Promise<void> => {
    for (const [endpoint, url] of [
      ['stats', statsUrl],
      ['upstreams', upstreamsUrl],
    ] as const) {
      const t = Date.now();
      const r = await timed(url, auth);
      appendFileSync(
        filteredFile,
        `${JSON.stringify({ t, endpoint, ms: r.ms, bytes: r.buffer.length, status: r.status })}\n`,
      );
    }
  };
  const unfiltered = async (): Promise<void> => {
    const rows = [];
    for (const [endpoint, url] of [
      ['stats', `${values.admin}/admin/api/stats`],
      ['upstreams', `${values.admin}/admin/api/upstreams`],
    ] as const) {
      const t = Date.now();
      const r = await timed(url, auth);
      rows.push({ t, endpoint, ms: r.ms, bytes: r.buffer.length, status: r.status });
    }
    writeFileSync(`${prefix}.unfiltered.json`, `${JSON.stringify(rows, null, 2)}\n`);
  };

  const unfilteredAtMs = Number(values['unfiltered-at'] ?? Number(values.duration) / 2) * 1000;
  let unfilteredDone = false;
  let nextScrape = 0;
  let nextPoll = 0;
  while (performance.now() - started < durationMs) {
    const elapsed = performance.now() - started;
    if (elapsed >= nextScrape) {
      nextScrape += SCRAPE_EVERY_MS;
      track(scrape());
    }
    if (elapsed >= nextPoll) {
      nextPoll += POLL_EVERY_MS;
      track(poll());
    }
    if (!unfilteredDone && elapsed >= unfilteredAtMs) {
      unfilteredDone = true;
      track(unfiltered());
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await Promise.all(inFlight);
  console.log(`probe ${values.phase ?? ''}: done`);
}

if (process.argv[1]?.endsWith('pool-matrix-probe.ts') === true) await main();
