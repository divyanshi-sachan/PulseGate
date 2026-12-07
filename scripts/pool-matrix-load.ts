/**
 * Reference workload for the pool-sizing matrix (LIVE_DEMO_ARCHITECTURE.md section 4d): a fixed open-loop request rate spread
 * round-robin over the first `sets` sets of a generated sandbox config, each request authenticated with its set's own key and
 * sent to that set's own routes. Mix (20 slots): route 8, cache 5, limit 3, retry 2, breaker 2. All requests are expected to
 * answer 200 (or 429 on the `limit` route). `retry` requests are plain: the mock's `_failTimes` counter is kept PER REPLICA,
 * so on the 3-replica `orders` upstream a fresh key fails on every replica in turn and the retry route would answer 503
 * (found while validating this pipeline; see the Milestone 0 report). The workload therefore does not inject failures.
 *
 * Load generator: this Node script on the host (undici fetch), NOT the k6 container, so it can use the per-set keys. Its
 * CPU is outside the gateway's container limits; the report records which generator ran.
 *
 *   node scripts/pool-matrix-load.ts --base http://127.0.0.1:18080 --manifest <manifest> --keys <keys> --sets 12 \
 *     --rps 100 --warmup-s 60 --measure-s 300 --out <summary.json>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const MIX = [
  ...Array<string>(8).fill('route'),
  ...Array<string>(5).fill('cache'),
  ...Array<string>(3).fill('limit'),
  ...Array<string>(2).fill('retry'),
  ...Array<string>(2).fill('breaker'),
] as const;

interface ManifestSet {
  id: string;
  pathPrefix: string;
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] ?? null;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      base: { type: 'string', default: 'http://127.0.0.1:18080' },
      manifest: { type: 'string' },
      keys: { type: 'string' },
      sets: { type: 'string', default: '12' },
      rps: { type: 'string', default: '100' },
      'warmup-s': { type: 'string', default: '60' },
      'measure-s': { type: 'string', default: '300' },
      out: { type: 'string' },
    },
  });
  if (values.manifest === undefined || values.keys === undefined || values.out === undefined) {
    throw new Error(
      'usage: --manifest <file> --keys <file> --out <file> [--sets --rps --warmup-s --measure-s --base]',
    );
  }
  const manifest = JSON.parse(readFileSync(values.manifest, 'utf8')) as { sets: ManifestSet[] };
  const keys = JSON.parse(readFileSync(values.keys, 'utf8')) as Record<string, string>;
  const sets = manifest.sets.slice(0, Math.min(Number(values.sets), manifest.sets.length));
  const rps = Number(values.rps);
  const warmupS = Number(values['warmup-s']);
  const measureS = Number(values['measure-s']);
  const totalMs = (warmupS + measureS) * 1000;
  const intervalMs = 1000 / rps;

  const byStatus: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  const latencies: number[] = [];
  let measured = 0;
  let sentMeasure = 0;
  let sent = 0;
  const pending = new Set<Promise<void>>();
  const started = performance.now();

  const send = (n: number, measure: boolean): void => {
    const set = sets[n % sets.length];
    const kind = MIX[n % MIX.length];
    if (set === undefined || kind === undefined) return;
    const key = keys[set.id];
    if (key === undefined) throw new Error(`no key for set ${set.id}`);
    const query = kind === 'cache' ? `?id=${String(n % 20)}` : '';
    const url = `${values.base}${set.pathPrefix}/${kind}/item${query}`;
    const at = performance.now();
    const request = fetch(url, {
      headers: { 'x-api-key': key },
      signal: AbortSignal.timeout(10_000),
    })
      .then(async (response) => {
        await response.arrayBuffer();
        if (!measure) return;
        byStatus[String(response.status)] = (byStatus[String(response.status)] ?? 0) + 1;
        byKind[kind] = (byKind[kind] ?? 0) + 1;
        latencies.push(performance.now() - at);
        measured++;
      })
      .catch(() => {
        if (!measure) return;
        byStatus['error'] = (byStatus['error'] ?? 0) + 1;
        measured++;
      })
      .finally(() => {
        pending.delete(request);
      });
    pending.add(request);
  };

  // Open-loop pacing: the schedule does not wait for responses.
  while (performance.now() - started < totalMs) {
    const elapsed = performance.now() - started;
    const due = Math.floor(elapsed / intervalMs) + 1;
    const inMeasure = elapsed >= warmupS * 1000;
    while (sent < due) {
      send(sent, inMeasure);
      if (inMeasure) sentMeasure++;
      sent++;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await Promise.all(pending);

  latencies.sort((a, b) => a - b);
  const summary = {
    generator: 'scripts/pool-matrix-load.ts (Node fetch on the host)',
    sets: sets.length,
    offeredRps: rps,
    warmupS,
    measureS,
    mix: { route: 8, cache: 5, limit: 3, retry: 2, breaker: 2 },
    sentInMeasure: sentMeasure,
    completedInMeasure: measured,
    byStatus,
    byKind,
    // Informational only (the budgets are on gateway resources, not on these latencies).
    latencyMs: {
      p50: percentile(latencies, 0.5),
      p95: percentile(latencies, 0.95),
      p99: percentile(latencies, 0.99),
    },
  };
  writeFileSync(values.out, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`load: ${String(measured)} measured requests, statuses ${JSON.stringify(byStatus)}`);
}

await main();
