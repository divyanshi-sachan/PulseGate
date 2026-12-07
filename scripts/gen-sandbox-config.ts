/**
 * Sandbox config generator for the live playground (docs/product/LIVE_DEMO_ARCHITECTURE.md sections 4 and 4d).
 *
 * Emits, for M disjoint "sets" (a set = lane k x generation g):
 *   routes.sandbox.yaml    gateway config: 5 routes, 2 upstreams (3 + 1 targets) per set
 *   clients.sandbox.yaml   one client per set, SHA-256 digests only (ADR-0031)
 *   manifest.sandbox.json  the ids each set owns (the BFF and the verifier iterate it)
 *   sandbox-keys.json      PLAINTEXT demo keys for the future BFF (mode 0600, git-ignored; never commit)
 *
 * No id is shared between sets, so cache keys, limiter buckets, stats series and breakers of different sets can never be
 * the same object. Health checks are deliberately off on every lane upstream (no hidden timers; ADR-0056 proposal).
 *
 * Output is deterministic for identical input. Keys are random unless `seed` is given (tests and matrix runs); the YAML
 * contains only digests, so with a seed the bytes are reproducible.
 *
 *   node scripts/gen-sandbox-config.ts --sets 48 --out config/sandbox [--seed s] [--replicas a,b,c] [--flaky url]
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { generateApiKey, hashApiKey } from '../apps/gateway/src/auth/api-key.ts';

export const DEFAULT_REPLICAS = [
  'http://mock-1:4001',
  'http://mock-2:4001',
  'http://mock-3:4001',
] as const;
export const DEFAULT_FLAKY = 'http://mock-flaky:4001';
export const MAX_LANES = 12;
export const ROUTE_KINDS = ['route', 'cache', 'limit', 'retry', 'breaker'] as const;

export interface GenerateOptions {
  /** Number of sets: 1..11 (one generation each) or a multiple of 12 (12 lanes x M/12 generations). */
  sets?: number;
  lanes?: number;
  generations?: number;
  /** Mock replicas of every `orders` upstream (exactly 3). */
  replicas?: readonly string[];
  /** The single target of every `flaky` upstream. */
  flaky?: string;
  /** Reproducible keys: key = f(seed, set id). Without it keys are random. */
  seed?: string;
}

export interface SetManifest {
  id: string;
  lane: number;
  generation: number;
  /** Request path prefix, e.g. `/l1g1`. */
  pathPrefix: string;
  routes: string[];
  upstreams: string[];
  targets: { upstream: string; id: string }[];
  client: string;
}

export interface Manifest {
  version: 1;
  lanes: number;
  generations: number;
  sets: SetManifest[];
}

export interface Generated {
  routesYaml: string;
  clientsYaml: string;
  manifest: Manifest;
  manifestJson: string;
  /** Plaintext keys by set id; written only to the git-ignored keys file. */
  keys: Record<string, string>;
  keysJson: string;
}

/** Lanes and generations for a requested number of sets. */
export function shapeOf(options: GenerateOptions): { lanes: number; generations: number } {
  if (options.lanes !== undefined || options.generations !== undefined) {
    const lanes = options.lanes ?? MAX_LANES;
    const generations = options.generations ?? 1;
    if (
      !Number.isInteger(lanes) ||
      lanes < 1 ||
      !Number.isInteger(generations) ||
      generations < 1
    ) {
      throw new Error('lanes and generations must be positive integers');
    }
    return { lanes, generations };
  }
  const sets = options.sets ?? 12;
  if (!Number.isInteger(sets) || sets < 1) throw new Error('sets must be a positive integer');
  if (sets < MAX_LANES) return { lanes: sets, generations: 1 };
  if (sets % MAX_LANES !== 0) {
    throw new Error(
      `sets must be below ${String(MAX_LANES)} or a multiple of ${String(MAX_LANES)}`,
    );
  }
  return { lanes: MAX_LANES, generations: sets / MAX_LANES };
}

function keyFor(setId: string, seed: string | undefined): string {
  if (seed === undefined) return generateApiKey();
  // 32 bytes -> the same shape as a real key (`pg_` + 43 base64url characters).
  return `pg_${createHash('sha256').update(`${seed}:${setId}`).digest('base64url')}`;
}

function setIdOf(lane: number, generation: number): string {
  return `L${String(lane)}g${String(generation)}`;
}

function manifestOf(lane: number, generation: number): SetManifest {
  const id = setIdOf(lane, generation);
  return {
    id,
    lane,
    generation,
    pathPrefix: `/${id.toLowerCase()}`,
    routes: ROUTE_KINDS.map((kind) => `${id}-${kind}`),
    upstreams: [`${id}-orders`, `${id}-flaky`],
    targets: [
      { upstream: `${id}-orders`, id: 't0' },
      { upstream: `${id}-orders`, id: 't1' },
      { upstream: `${id}-orders`, id: 't2' },
      { upstream: `${id}-flaky`, id: 't0' },
    ],
    client: `${id}-client`,
  };
}

function upstreamsYaml(set: SetManifest, replicas: readonly string[], flaky: string): string[] {
  return [
    `  - id: ${set.id}-orders`,
    '    targets:',
    ...replicas.map((url) => `      - '${url}'`),
    '    loadBalancing: round-robin',
    '    outlierEjection: { consecutiveFailures: 3, ejectionMs: 5000, maxEjectedPercent: 50 }',
    `  - id: ${set.id}-flaky`,
    `    baseUrl: '${flaky}'`,
    '    circuitBreaker:',
    '      failureThreshold: 5',
    '      openDurationMs: 8000',
    '      halfOpenMaxRequests: 1',
    '      halfOpenSuccessThreshold: 1',
  ];
}

function routesYaml(set: SetManifest): string[] {
  const route = (
    kind: (typeof ROUTE_KINDS)[number],
    upstream: string,
    rateLimit: string,
    rest: string[],
  ): string[] => [
    `  - id: ${set.id}-${kind}`,
    `    pathPrefix: '${set.pathPrefix}/${kind}'`,
    "    methods: ['GET']",
    `    upstreamId: ${set.id}-${upstream}`,
    '    auth: { required: true }',
    `    rateLimit: ${rateLimit}`,
    ...rest,
  ];
  const open = '{ capacity: 1000, refillRatePerSecond: 1000 }';
  return [
    ...route('route', 'orders', open, ['    timeoutMs: 2000']),
    ...route('cache', 'orders', open, [
      '    timeoutMs: 2000',
      "    cache: { enabled: true, ttlSeconds: 20, scope: 'client' }",
    ]),
    // Scenario 3: a small bucket that refills in 5 s, so the set decays quickly.
    ...route('limit', 'orders', '{ capacity: 10, refillRatePerSecond: 2 }', [
      '    timeoutMs: 2000',
    ]),
    // Single-target upstream: the mock's `_failTimes` counter is kept per replica, so on a multi-replica upstream a fresh
    // key fails once per replica and retry-then-success is not deterministic. The exhaustion variant (3 failures) must
    // not open the shared breaker, hence failureThreshold 5 below.
    ...route('retry', 'flaky', open, [
      '    timeoutMs: 2000',
      '    attemptTimeoutMs: 500',
      '    retries: { maxAttempts: 3, baseDelayMs: 5, maxDelayMs: 50 }',
    ]),
    ...route('breaker', 'flaky', open, ['    timeoutMs: 1500', '    retries: { maxAttempts: 1 }']),
  ];
}

export function generate(options: GenerateOptions = {}): Generated {
  const { lanes, generations } = shapeOf(options);
  const replicas = options.replicas ?? DEFAULT_REPLICAS;
  if (replicas.length !== 3)
    throw new Error('exactly 3 replicas are required (the manifest has 3 orders targets)');
  const flaky = options.flaky ?? DEFAULT_FLAKY;

  const sets: SetManifest[] = [];
  for (let generation = 1; generation <= generations; generation++) {
    for (let lane = 1; lane <= lanes; lane++) sets.push(manifestOf(lane, generation));
  }

  const keys: Record<string, string> = {};
  for (const set of sets) keys[set.id] = keyFor(set.id, options.seed);

  const routesText = [
    '# Generated by scripts/gen-sandbox-config.ts (docs/product/LIVE_DEMO_ARCHITECTURE.md). Do not edit.',
    `# ${String(sets.length)} sets = ${String(lanes)} lanes x ${String(generations)} generations.`,
    '# Admin and operations listen on all interfaces: the sandbox network is internal and nothing is published (section 9).',
    'admin:',
    "  host: '0.0.0.0'",
    '  port: 9090',
    'operations:',
    "  host: '0.0.0.0'",
    '  port: 9091',
    '',
    'upstreams:',
    ...sets.flatMap((set) => upstreamsYaml(set, replicas, flaky)),
    '',
    'routes:',
    ...sets.flatMap((set) => routesYaml(set)),
    '',
  ].join('\n');

  const clientsText = [
    '# Generated by scripts/gen-sandbox-config.ts; SHA-256 digests only (ADR-0031).',
    'clients:',
    ...sets.flatMap((set) => [
      `  - id: ${set.client}`,
      '    keys:',
      `      - { id: k1, sha256: '${hashApiKey(keys[set.id] ?? '')}' }`,
    ]),
    '',
  ].join('\n');

  const manifest: Manifest = { version: 1, lanes, generations, sets };
  return {
    routesYaml: routesText,
    clientsYaml: clientsText,
    manifest,
    manifestJson: `${JSON.stringify(manifest, null, 2)}\n`,
    keys,
    keysJson: `${JSON.stringify(keys, null, 2)}\n`,
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      sets: { type: 'string' },
      lanes: { type: 'string' },
      generations: { type: 'string' },
      out: { type: 'string', default: 'config/sandbox' },
      seed: { type: 'string' },
      replicas: { type: 'string' },
      flaky: { type: 'string' },
    },
  });
  const options: GenerateOptions = {
    ...(values.sets === undefined ? {} : { sets: Number(values.sets) }),
    ...(values.lanes === undefined ? {} : { lanes: Number(values.lanes) }),
    ...(values.generations === undefined ? {} : { generations: Number(values.generations) }),
    ...(values.seed === undefined ? {} : { seed: values.seed }),
    ...(values.replicas === undefined ? {} : { replicas: values.replicas.split(',') }),
    ...(values.flaky === undefined ? {} : { flaky: values.flaky }),
  };
  const result = generate(options);
  const out = values.out;
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'routes.sandbox.yaml'), result.routesYaml);
  await writeFile(join(out, 'clients.sandbox.yaml'), result.clientsYaml);
  await writeFile(join(out, 'manifest.sandbox.json'), result.manifestJson);
  // Plaintext keys: readable by the owner only; the output directory is git-ignored.
  await writeFile(join(out, 'sandbox-keys.json'), result.keysJson, { mode: 0o600 });
  console.log(
    `${String(result.manifest.sets.length)} sets (${String(result.manifest.lanes)} lanes x ${String(result.manifest.generations)} generations) written to ${out}`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
