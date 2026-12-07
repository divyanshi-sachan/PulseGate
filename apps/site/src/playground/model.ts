/**
 * Pure data shaping for the playground UI. Every answer comes from response headers, the status and the session's own
 * counters; anything the gateway does not report is said to be unreported, never inferred (ADR-0057).
 */
export interface Reply {
  status: number;
  headers: Record<string, string>;
  service: string | null;
  errorCode: string | null;
  durationMs: number;
}

export interface Sample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

export const SCENARIOS = [
  { id: 'routing', label: 'Routing', input: { scenario: 'routing', count: 3 }, kind: 'route' },
  { id: 'cache', label: 'Cache', input: { scenario: 'cache' }, kind: 'cache' },
  {
    id: 'rate-limit',
    label: 'Rate limit (20 requests)',
    input: { scenario: 'rate-limit', count: 20 },
    kind: 'limit',
  },
  {
    id: 'retry-recover',
    label: 'Retry that recovers',
    input: { scenario: 'retry', variant: 'recover' },
    kind: 'retry',
  },
  {
    id: 'retry-exhaust',
    label: 'Retry that gives up',
    input: { scenario: 'retry', variant: 'exhaust' },
    kind: 'retry',
  },
  {
    id: 'breaker',
    label: 'Circuit breaker',
    input: { scenario: 'breaker', count: 8 },
    kind: 'breaker',
  },
] as const;

export type ScenarioChoice = (typeof SCENARIOS)[number];

const NOT_REPORTED = 'not reported by the gateway';

export function explain(reply: Reply, routeId: string): [question: string, answer: string][] {
  const { headers, status, errorCode, service } = reply;
  const remaining = headers['x-ratelimit-remaining'];
  let limited = remaining === undefined ? NOT_REPORTED : `allowed, ${remaining} left`;
  if (errorCode === 'RATE_LIMIT_EXCEEDED' || status === 429) {
    limited = `rejected, retry after ${headers['retry-after'] ?? '?'} s`;
  }
  let upstream = NOT_REPORTED;
  if (service !== null) upstream = `answered by ${service}`;
  if (errorCode === 'CIRCUIT_OPEN') upstream = 'not called: the circuit breaker is open';
  if (status === 429) upstream = 'not called: rejected before the upstream';
  if (headers['x-cache'] === 'HIT') upstream = 'not called: served from the cache';
  return [
    ['Which route matched?', routeId],
    ['Was it rate limited?', limited],
    ['Was the cache checked?', headers['x-cache'] ?? NOT_REPORTED],
    ['Did the gateway call the upstream?', upstream],
    [
      'What did the client receive?',
      `${String(status)}${errorCode === null ? '' : ` ${errorCode}`} in ${reply.durationMs.toFixed(0)} ms`,
    ],
  ];
}

export function totals(samples: Sample[]): [label: string, value: number][] {
  const sum = (name: string, labels: Record<string, string> = {}) =>
    samples
      .filter((s) => s.name === name && Object.entries(labels).every(([k, v]) => s.labels[k] === v))
      .reduce((total, s) => total + s.value, 0);
  return [
    ['Requests', sum('pulsegate_requests_total')],
    ['Upstream attempts', sum('pulsegate_upstream_requests_total')],
    ['Retries', sum('pulsegate_retries_total')],
    ['Cache hits', sum('pulsegate_cache_requests_total', { result: 'hit' })],
    [
      'Rate-limit rejections',
      sum('pulsegate_rate_limit_decisions_total', { decision: 'rejected' }),
    ],
  ];
}

export function problem(code: string, retryAfterSeconds?: number): string {
  const retry =
    retryAfterSeconds === undefined ? '' : ` Try again in ${String(retryAfterSeconds)} s.`;
  const text: Record<string, string> = {
    DEMO_AT_CAPACITY: 'Every sandbox is in use.',
    DEMO_RESTARTING: 'The demo is restarting.',
    DEMO_UNAVAILABLE: 'The demo is unavailable.',
    SESSION_EXPIRED: 'Your session ended. Start a new one.',
    QUOTA_EXCEEDED: 'Request limit reached.',
  };
  return `${text[code] ?? 'The demo could not complete that.'}${retry}`;
}
