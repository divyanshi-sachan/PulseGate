import type { SetManifest } from './manifest.ts';

export interface Sample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

/**
 * Families a session may see (section 4a). `counter` values are shown as deltas from the lease baseline, `gauge` as is.
 * Everything else (gateway-wide gauges, evictions, lease events, process metrics) is never session data.
 */
const FAMILIES: Record<string, 'counter' | 'gauge'> = {
  pulsegate_requests_total: 'counter',
  pulsegate_request_duration_seconds: 'counter',
  pulsegate_retries_total: 'counter',
  pulsegate_rate_limit_decisions_total: 'counter',
  pulsegate_cache_requests_total: 'counter',
  pulsegate_cache_stores_total: 'counter',
  pulsegate_cache_coalesce_fallbacks_total: 'counter',
  pulsegate_upstream_requests_total: 'counter',
  pulsegate_upstream_duration_seconds: 'counter',
  pulsegate_circuit_breaker_transitions_total: 'counter',
  pulsegate_circuit_breaker_state: 'gauge',
  pulsegate_upstream_target_requests_total: 'counter',
  pulsegate_upstream_target_ejections_total: 'counter',
  pulsegate_upstream_target_state: 'gauge',
};

const LINE = /^([a-zA-Z_:][\w:]*)\{(.*)\} (\S+)$/;
const LABEL = /(\w+)="((?:[^"\\]|\\.)*)"/g;

function familyOf(name: string): 'counter' | 'gauge' | undefined {
  return FAMILIES[name] ?? FAMILIES[name.replace(/_(bucket|sum|count)$/, '')];
}

/** The samples of an exposition text whose every id label belongs to this set. Anything unlabelled or foreign is dropped. */
export function scopedSamples(text: string, set: SetManifest): Sample[] {
  const out: Sample[] = [];
  for (const line of text.split('\n')) {
    const match = LINE.exec(line);
    if (match === null) continue;
    const [, name = '', body = '', raw = ''] = match;
    if (familyOf(name) === undefined) continue;
    const labels = Object.fromEntries([...body.matchAll(LABEL)].map((m) => [m[1], m[2]])) as Record<
      string,
      string
    >;
    const { route, upstream, target } = labels;
    if (route === undefined && upstream === undefined) continue;
    if (route !== undefined && !set.routes.includes(route)) continue;
    if (upstream !== undefined && !set.upstreams.includes(upstream)) continue;
    if (
      target !== undefined &&
      !set.targets.some((t) => t.upstream === upstream && t.id === target)
    )
      continue;
    out.push({ name, labels, value: Number(raw) });
  }
  return out;
}

const keyOf = (sample: Sample) => `${sample.name}${JSON.stringify(sample.labels)}`;

/**
 * Counter increases since the baseline (zero increases omitted); gauges as they are. `decreased` means the gateway
 * restarted or the data is corrupt, so the baseline no longer applies.
 */
export function counterDeltas(
  baseline: Sample[],
  current: Sample[],
): { samples: Sample[]; decreased: boolean } {
  const before = new Map(baseline.map((s) => [keyOf(s), s.value]));
  let decreased = false;
  const samples: Sample[] = [];
  for (const sample of current) {
    if (familyOf(sample.name) === 'gauge') {
      samples.push(sample);
      continue;
    }
    const delta = sample.value - (before.get(keyOf(sample)) ?? 0);
    if (delta < 0) decreased = true;
    if (delta > 0) samples.push({ ...sample, value: delta });
  }
  const present = new Set(current.map(keyOf));
  if (baseline.some((s) => s.value > 0 && !present.has(keyOf(s)))) decreased = true;
  return { samples, decreased };
}
