import type { SetManifest } from './manifest.ts';
import type { SetRead } from './sandbox.ts';

function anyCount(value: unknown): boolean {
  if (typeof value === 'number') return value !== 0;
  if (typeof value !== 'object' || value === null) return false;
  return Object.values(value).some(anyCount);
}

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join() === [...b].sort().join();

/**
 * The clean predicate, items 1-4 of section 4b (items 5 and 6 need history and the lease table). Returns the reasons a
 * set is not clean; an empty list is the only meaning of "clean".
 */
export function cleanViolations(set: SetManifest, read: SetRead): string[] {
  const violations: string[] = [];
  if (
    !sameIds(
      read.routes.map((r) => r.id),
      set.routes,
    )
  )
    violations.push('route-manifest');
  if (
    !sameIds(
      read.upstreams.map((u) => u.id),
      set.upstreams,
    )
  )
    violations.push('upstream-manifest');
  const targetIds = read.upstreams.flatMap((u) => u.targets.map((t) => `${u.id}/${t.id}`));
  if (
    !sameIds(
      targetIds,
      set.targets.map((t) => `${t.upstream}/${t.id}`),
    )
  ) {
    violations.push('target-manifest');
  }
  for (const route of read.routes) {
    const { counters, latency } = route.series.window;
    if (anyCount(counters) || latency.p50.observations !== 0) violations.push('route-window');
  }
  for (const upstream of read.upstreams) {
    const { counters, latency } = upstream.series.window;
    if (anyCount(counters) || latency.p50.observations !== 0) violations.push('upstream-window');
    const { state, consecutiveFailures, halfOpenInFlight } = upstream.breaker;
    if (state !== 'closed' || consecutiveFailures !== 0 || halfOpenInFlight !== 0) {
      violations.push('breaker');
    }
    if (upstream.activeHealthCheck) violations.push('health-check-enabled');
    for (const target of upstream.targets) {
      if (target.state !== 'healthy' || target.inFlight !== 0 || target.consecutiveFailures !== 0) {
        violations.push('target');
      }
    }
  }
  return violations;
}
