/**
 * Environment metadata for a pool-matrix run (same spirit as bench-meta.ts): hardware, OS, Docker and its limits, versions,
 * git state, the workload parameters and the SHA-256 of every file that defines the workload. Written to <run-dir>/meta.json
 * by scripts/pool-matrix.sh before the first measurement.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus, totalmem, type as osType, release, arch } from 'node:os';
import { join } from 'node:path';

const dir = process.argv[2];
if (dir === undefined) throw new Error('usage: node scripts/pool-matrix-meta.ts <run-dir>');

function run(command: string, args: string[]): string {
  try {
    return execFileSync(command, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}
const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');
const num = (name: string, fallback: number): number => Number(process.env[name] ?? fallback);

const dockerInfo = JSON.parse(run('docker', ['info', '--format', '{{json .}}']) || '{}') as Record<
  string,
  unknown
>;
const sets = (process.env['POOL_MATRIX_SETS'] ?? '1 12 24 48')
  .split(/\s+/)
  .filter((s) => s !== '')
  .map(Number);
const repeats = num('POOL_MATRIX_REPEATS', 3);
const idleS = num('POOL_MATRIX_IDLE_S', 300);
const loadS = num('POOL_MATRIX_LOAD_S', 300);
const warmupS = num('POOL_MATRIX_WARMUP_S', 60);
const rps = num('POOL_MATRIX_RPS', 100);
const full = sets.join(' ') === '1 12 24 48';
const smoke = !full || repeats < 3 || idleS < 300 || loadS < 300 || warmupS < 60 || rps !== 100;

const files = [
  'docker-compose.pool-matrix.yml',
  'scripts/pool-matrix.sh',
  'scripts/pool-matrix-load.ts',
  'scripts/pool-matrix-probe.ts',
  'scripts/pool-matrix-report.ts',
  'scripts/gen-sandbox-config.ts',
].sort();
const workloadHashes: Record<string, string> = {};
for (const file of files) workloadHashes[file] = sha(file);

const meta = {
  kind: 'pool-matrix',
  /** A run that is not the full matrix at full durations is a smoke run and can never produce a verdict. */
  smoke,
  startedAt: new Date().toISOString(),
  host: {
    cpuModel:
      [run('sysctl', ['-n', 'machdep.cpu.brand_string']), cpus()[0]?.model ?? ''].find(
        (v) => v !== '',
      ) ?? '',
    logicalCpus: cpus().length,
    memoryBytes: totalmem(),
    os: `${osType()} ${release()} (${arch()})`,
  },
  docker: {
    serverVersion: dockerInfo['ServerVersion'] ?? '',
    operatingSystem: dockerInfo['OperatingSystem'] ?? '',
    cpus: dockerInfo['NCPU'] ?? null,
    memoryBytes: dockerInfo['MemTotal'] ?? null,
    composeVersion: run('docker', ['compose', 'version', '--short']),
  },
  limits: { gateway: { cpus: 2, memory: '512m' }, mocks: { cpus: 1, memory: '256m' } },
  versions: { node: process.version, nodeImage: 'node:26.4.0-slim' },
  git: {
    commit: run('git', ['rev-parse', 'HEAD']),
    dirtyFiles: run('git', ['status', '--porcelain'])
      .split('\n')
      .filter((l) => l.trim() !== '').length,
  },
  workload: {
    sets,
    repeats,
    idleSeconds: idleS,
    warmupSeconds: warmupS,
    measureSeconds: loadS,
    offeredRps: rps,
    setsLoaded: 'min(M, 12), round-robin, each with its own key and routes',
    mix: 'route 8, cache 5, limit 3, retry 2, breaker 2 (of 20)',
    loadGenerator:
      'scripts/pool-matrix-load.ts (Node fetch on the host, outside the container limits)',
    scrapeEveryMs: 5000,
    filteredPollEveryMs: 2000,
    gzipLevel: 'node:zlib default (6)',
    dockerStatsSampling: 'docker stats --no-stream in a loop (about 0.5-1 Hz)',
    heapMetric: 'pulsegate_nodejs_heap_size_used_bytes + pulsegate_nodejs_external_memory_bytes',
    eventLoopMetric:
      'pulsegate_nodejs_eventloop_lag_max_seconds (reset at every scrape; first scrape of a phase excluded)',
  },
  workloadHashes,
};
writeFileSync(join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
