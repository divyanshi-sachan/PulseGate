import type { Clock } from './clock.ts';
import type { SetManifest } from './manifest.ts';
import { scopedSamples } from './metrics.ts';
import { cleanViolations } from './predicate.ts';
import type { SandboxPort, SetRead } from './sandbox.ts';

export type RetireReason = 'in-flight' | 'upstream' | 'inconclusive' | 'not-clean' | 'manifest';

export type CleanupResult = { ready: true } | { ready: false; reason: RetireReason };

export const SCRUB_ROUNDS = 3;
export const COOLING_MS = 310_000;
const SCRUB_DEADLINE_MS = 120_000;
const PROBE_WAIT_MS = 5000;

export interface CleanupContext {
  set: SetManifest;
  sandbox: SandboxPort;
  clock: Clock;
  openDurationMs: number;
  ejectionMs: number;
  /** Requests this process has outstanding for the set. */
  inFlight: () => number;
  /** Time the last request to the set settled. */
  lastSettledAt: () => number;
  /** Sends one request and records its settlement. */
  send: (path: string) => ReturnType<SandboxPort['send']>;
  onPhase?: (phase: 'scrubbing' | 'cooling' | 'verifying', readyAt?: number) => void;
}

type Upstream = SetRead['upstreams'][number];

class Retire extends Error {
  readonly reason: RetireReason;
  constructor(reason: RetireReason) {
    super(reason);
    this.reason = reason;
  }
}

const successes = async (ctx: CleanupContext, upstream: string, target: string) =>
  scopedSamples(await ctx.sandbox.metricsText(), ctx.set)
    .filter(
      (s) =>
        s.name === 'pulsegate_upstream_target_requests_total' &&
        s.labels['upstream'] === upstream &&
        s.labels['target'] === target &&
        s.labels['outcome'] === 'success',
    )
    .reduce((sum, s) => sum + s.value, 0);

async function waitForQuiet(ctx: CleanupContext): Promise<void> {
  for (let waited = 0; ctx.inFlight() > 0; waited += 100) {
    if (waited >= PROBE_WAIT_MS) throw new Retire('in-flight');
    await ctx.clock.sleep(100);
  }
}

async function upstreamState(ctx: CleanupContext, id: string): Promise<Upstream> {
  const found = (await ctx.sandbox.read(ctx.set)).upstreams.find((u) => u.id === id);
  if (found === undefined) throw new Retire('manifest');
  return found;
}

/**
 * One upstream, section 4b: never a blind scrub. The multi-target upstream needs attributed success evidence from every
 * replica at every cleanup; a single-target one only when its breaker or target was not already clean.
 */
async function scrubUpstream(ctx: CleanupContext, id: string, deadline: number): Promise<void> {
  const first = await upstreamState(ctx, id);
  const dirty =
    first.breaker.state !== 'closed' ||
    first.breaker.consecutiveFailures > 0 ||
    first.targets.some((t) => t.state !== 'healthy' || t.consecutiveFailures > 0);
  if (!dirty && first.targets.length === 1) return;

  const kind = id.endsWith('-flaky') ? 'breaker' : 'route';
  const path = `${ctx.set.pathPrefix}/${kind}/scrub`;
  const baseline = new Map<string, number>();
  const echoed = new Set<string>();
  for (const target of first.targets) {
    const replica = ctx.sandbox.replicaFor(target.url);
    if (replica === undefined || !(await ctx.sandbox.replicaHealthy(replica))) {
      throw new Retire('upstream');
    }
    baseline.set(target.id, await successes(ctx, id, target.id));
  }
  let openSince: number | undefined = first.breaker.state === 'open' ? ctx.clock.now() : undefined;

  for (let round = 0; round < SCRUB_ROUNDS; round++) {
    for (let attempt = 0; attempt < first.targets.length * 3; attempt++) {
      if (ctx.clock.now() > deadline) throw new Retire('upstream');
      const state = await upstreamState(ctx, id);
      const { breaker } = state;
      if (breaker.state === 'open') {
        openSince ??= ctx.clock.now();
        const remaining = openSince + ctx.openDurationMs + 1000 - ctx.clock.now();
        if (remaining > 0) await ctx.clock.sleep(remaining);
      }
      if (breaker.state === 'half-open' && breaker.halfOpenInFlight > 0) {
        await ctx.clock.sleep(PROBE_WAIT_MS);
        if ((await upstreamState(ctx, id)).breaker.halfOpenInFlight > 0) {
          throw new Retire('upstream');
        }
      }
      const missing = [];
      for (const target of state.targets) {
        const replica = ctx.sandbox.replicaFor(target.url);
        const gained = (await successes(ctx, id, target.id)) - (baseline.get(target.id) ?? 0);
        const proven = replica !== undefined && echoed.has(replica.service) && gained >= 1;
        if (!proven || target.state !== 'healthy' || target.consecutiveFailures > 0) {
          missing.push(target);
        }
      }
      if (missing.length === 0 && breaker.state === 'closed' && breaker.consecutiveFailures === 0) {
        for (const target of state.targets) {
          const replica = ctx.sandbox.replicaFor(target.url);
          if (replica === undefined || !(await ctx.sandbox.replicaHealthy(replica))) {
            throw new Retire('upstream');
          }
        }
        return;
      }
      try {
        const reply = await ctx.send(path);
        if (reply.status !== 200 || reply.service === null) {
          openSince = undefined;
          break; // a failed attempt consumes the round
        }
        echoed.add(reply.service);
        openSince = undefined;
      } catch {
        break;
      }
    }
    if (round < SCRUB_ROUNDS - 1) {
      await ctx.clock.sleep(Math.max(ctx.openDurationMs, ctx.ejectionMs) + 1000);
      openSince = undefined;
    }
  }
  throw new Retire('upstream');
}

/** Two consecutive reads, 1 s apart, with nothing in flight on either side; returns the time of the first. */
async function quiescentSince(ctx: CleanupContext): Promise<number> {
  for (let tries = 0; tries < 5; tries++) {
    const idle = async () =>
      ctx.inFlight() === 0 &&
      (await ctx.sandbox.read(ctx.set)).upstreams.every((u) =>
        u.targets.every((t) => t.inFlight === 0),
      );
    const at = ctx.clock.now();
    if (await idle()) {
      await ctx.clock.sleep(1000);
      if (await idle()) return at;
    }
    await ctx.clock.sleep(1000);
  }
  throw new Retire('in-flight');
}

/** Everything that must not differ between the two verification reads. */
const fingerprint = (read: SetRead) =>
  JSON.stringify([
    read.instanceId,
    read.upstreams.map((u) => [u.id, u.breaker.state, u.targets.map((t) => t.ejections)]),
  ]);

/** Two clean, agreeing reads at least 2 s apart. */
export async function verifyTwice(
  set: SetManifest,
  sandbox: SandboxPort,
  clock: Clock,
): Promise<CleanupResult> {
  const first = await sandbox.read(set);
  await clock.sleep(2000);
  const second = await sandbox.read(set);
  if (cleanViolations(set, first).length > 0 || cleanViolations(set, second).length > 0) {
    return { ready: false, reason: 'not-clean' };
  }
  if (fingerprint(first) !== fingerprint(second)) return { ready: false, reason: 'inconclusive' };
  return { ready: true };
}

/** releasing -> scrubbing -> cooling -> verifying. Anything failed, missing or unreadable retires the set. */
export async function runCleanup(ctx: CleanupContext): Promise<CleanupResult> {
  try {
    await waitForQuiet(ctx);
    ctx.onPhase?.('scrubbing');
    const deadline = ctx.clock.now() + SCRUB_DEADLINE_MS;
    for (const id of ctx.set.upstreams) await scrubUpstream(ctx, id, deadline);

    const quiet = await quiescentSince(ctx);
    const readyAt = Math.max(ctx.lastSettledAt(), quiet) + COOLING_MS;
    ctx.onPhase?.('cooling', readyAt);
    const calls = await ctx.sandbox.upstreamCalls(ctx.set);
    await ctx.clock.sleep(Math.max(0, readyAt - ctx.clock.now()));

    ctx.onPhase?.('verifying', readyAt);
    const result = await verifyTwice(ctx.set, ctx.sandbox, ctx.clock);
    if (!result.ready) return result;
    if ((await ctx.sandbox.upstreamCalls(ctx.set)) !== calls) {
      return { ready: false, reason: 'inconclusive' };
    }
    return result;
  } catch (error) {
    return { ready: false, reason: error instanceof Retire ? error.reason : 'inconclusive' };
  }
}
