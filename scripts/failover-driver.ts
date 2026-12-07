/**
 * Failover driver (ADR-0051), started by scripts/failover.sh against docker-compose.replicas.yml.
 *
 * Sends GETs at a fixed rate through the gateway, kills one of three replicas mid-run (`docker compose kill`, SIGKILL),
 * and reports what clients saw. Pre-registered correctness gates (docs/plans/portfolio-improvements.md §2):
 *   G1  the killed replica's target is ejected within EJECTION_BOUND_MS of the kill;
 *   G2  after the ejection no further attempt is sent to it (its failed-attempt counter stops growing);
 *   G3  in the last SETTLED_MS of the run, every request succeeded and none was served by the killed replica;
 *   G4  the two surviving replicas both kept serving.
 * The error count, the time to ejection and the latency are reported, not gated, until a repeatable baseline exists.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const RATE = Number(process.env['FAILOVER_RATE'] ?? 200);
const DURATION_MS = Number(process.env['FAILOVER_DURATION_MS'] ?? 20_000);
const KILL_AT_MS = Number(process.env['FAILOVER_KILL_AT_MS'] ?? 6_000);
const SETTLED_MS = 5_000;
const EJECTION_BOUND_MS = 5_000;
const KILLED = 'replica-2'; // the second target, t1
const KILLED_TARGET = 't1';
const PROJECT = process.env['FAILOVER_COMPOSE_PROJECT'] ?? 'pulsegate-failover';
const TOKEN = 'pulsegate-failover-admin-token-not-a-secret';
const COMPOSE = ['compose', '-p', PROJECT, '-f', 'docker-compose.replicas.yml'];

interface Sample {
  /** ms since the start of the load */
  at: number;
  status: number;
  service: string | null;
  latencyMs: number;
}

const t0 = performance.now();
const since = (): number => performance.now() - t0;
const samples: Sample[] = [];
let killedAt: number | undefined;
let ejectedAt: number | undefined;

async function one(): Promise<void> {
  const at = since();
  try {
    const response = await fetch('http://127.0.0.1:8080/orders/item', {
      signal: AbortSignal.timeout(5_000),
    });
    const text = await response.text();
    let service: string | null = null;
    try {
      service = (JSON.parse(text) as { service?: string }).service ?? null;
    } catch {
      // gateway error bodies are JSON too, but a non-JSON body is just "no service"
    }
    samples.push({ at, status: response.status, service, latencyMs: since() - at });
  } catch {
    samples.push({ at, status: 0, service: null, latencyMs: since() - at });
  }
}

async function targetState(): Promise<string | undefined> {
  try {
    const response = await fetch('http://127.0.0.1:9090/admin/api/upstreams', {
      headers: { authorization: `Bearer ${TOKEN}` },
      signal: AbortSignal.timeout(1_000),
    });
    const body = (await response.json()) as {
      upstreams: { targets: { id: string; state: string }[] }[];
    };
    return body.upstreams[0]?.targets.find((t) => t.id === KILLED_TARGET)?.state;
  } catch {
    return undefined;
  }
}

/** Failed attempts the gateway sent to the killed target, read from /metrics inside the container. */
function failedAttemptsOnKilled(): number {
  const script =
    "fetch('http://127.0.0.1:9091/metrics').then((r) => r.text()).then((t) => console.log(t))";
  const result = spawnSync('docker', [...COMPOSE, 'exec', '-T', 'gateway', 'node', '-e', script], {
    encoding: 'utf8',
  });
  const line = result.stdout
    .split('\n')
    .find(
      (l) =>
        l.startsWith('pulsegate_upstream_target_requests_total{') &&
        l.includes(`target="${KILLED_TARGET}"`) &&
        l.includes('outcome="failure"'),
    );
  return line === undefined ? 0 : Number(line.split(' ').at(-1));
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const inflight = new Set<Promise<void>>();
  const interval = 1000 / RATE;
  let sent = 0;
  let killed = false;
  let failedAtEjection: number | undefined;
  let probing = false;

  while (since() < DURATION_MS) {
    // Open-loop pacing: the schedule does not wait for responses, so a stall shows up as latency, not as less load.
    const due = Math.floor(since() / interval) + 1;
    while (sent < due) {
      const request = one().finally(() => inflight.delete(request));
      inflight.add(request);
      sent++;
    }
    if (!killed && since() >= KILL_AT_MS) {
      killed = true;
      const result = spawnSync('docker', [...COMPOSE, 'kill', KILLED], { encoding: 'utf8' });
      if (result.status !== 0) throw new Error(`docker kill failed: ${result.stderr}`);
      killedAt = since();
    }
    if (killedAt !== undefined && ejectedAt === undefined && !probing) {
      probing = true;
      void targetState().then((state) => {
        if (state === 'ejected') ejectedAt = since();
        probing = false;
      });
    }
    if (ejectedAt !== undefined && failedAtEjection === undefined && since() > ejectedAt + 500) {
      failedAtEjection = failedAttemptsOnKilled();
    }
    await sleep(5);
  }
  await Promise.all(inflight);
  const failedAtEnd = failedAttemptsOnKilled();

  const errors = samples.filter((s) => s.status !== 200);
  const afterKill = samples.filter((s) => killedAt !== undefined && s.at >= killedAt);
  const settled = samples.filter((s) => s.at >= DURATION_MS - SETTLED_MS);
  const served = (service: string): number => samples.filter((s) => s.service === service).length;
  const sortedLatency = samples.map((s) => s.latencyMs).sort((a, b) => a - b);
  const pct = (p: number): number => sortedLatency[Math.floor((sortedLatency.length - 1) * p)] ?? 0;
  const lastFromKilled = samples
    .filter((s) => s.service === KILLED)
    .reduce((max, s) => Math.max(max, s.at), 0);
  const timeToEjectionMs =
    killedAt === undefined || ejectedAt === undefined ? undefined : ejectedAt - killedAt;

  const gates = {
    G1_ejected_within_bound:
      timeToEjectionMs !== undefined && timeToEjectionMs <= EJECTION_BOUND_MS,
    G2_no_attempts_after_ejection:
      failedAtEjection !== undefined && failedAtEnd === failedAtEjection,
    G3_settled_window_clean: settled.every((s) => s.status === 200 && s.service !== KILLED),
    G4_survivors_served: served('replica-1') > 0 && served('replica-3') > 0,
  };
  const result = {
    config: { rate: RATE, durationMs: DURATION_MS, killAtMs: KILL_AT_MS, killed: KILLED },
    requests: samples.length,
    errors: errors.length,
    errorsAfterKill: afterKill.filter((s) => s.status !== 200).length,
    errorStatuses: Object.fromEntries(
      [...new Set(errors.map((s) => s.status))].map((status) => [
        String(status),
        errors.filter((s) => s.status === status).length,
      ]),
    ),
    servedBy: {
      'replica-1': served('replica-1'),
      'replica-2': served('replica-2'),
      'replica-3': served('replica-3'),
    },
    killedAtMs: killedAt,
    timeToEjectionMs,
    lastServedByKilledMs: lastFromKilled === 0 ? undefined : lastFromKilled,
    failedAttemptsOnKilled: { atEjection: failedAtEjection, atEnd: failedAtEnd },
    latencyMs: { p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), max: sortedLatency.at(-1) ?? 0 },
    gates,
  };

  mkdirSync('benchmarks/reports/raw', { recursive: true });
  const file = `benchmarks/reports/raw/failover-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
  console.log(`raw result: ${file}`);
  if (!Object.values(gates).every(Boolean)) {
    console.error('FAIL: a pre-registered gate did not hold');
    process.exit(1);
  }
  console.log('OK: all failover gates held');
}

await main();
