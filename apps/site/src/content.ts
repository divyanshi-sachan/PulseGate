/** Feature inventory with its public label (ADR-0061; source: docs/product/PRODUCT_DISCOVERY.md section 2). */
export type Label = 'Available' | 'Experimental' | 'Planned';

export interface Feature {
  name: string;
  what: string;
  label: Label;
}

export const REPO = 'https://github.com/divyanshi-sachan/PulseGate';

const f = (label: Label, name: string, what: string): Feature => ({ label, name, what });

export const features: Feature[] = [
  f('Available', 'Routing', 'Longest-prefix matching with 404 and 405.'),
  f('Available', 'API-key authentication', 'Only SHA-256 digests are stored; keys can expire.'),
  f(
    'Available',
    'Rate limiting',
    'Token buckets, local or shared through Redis, with an explicit fail-open or fail-closed policy.',
  ),
  f('Available', 'Response cache', 'Conservative GET caching that never shares personalised data.'),
  f('Available', 'Request coalescing', 'Simultaneous misses on one key make one upstream call.'),
  f(
    'Available',
    'Timeouts and retries',
    'Bounded attempts with jitter, within one deadline, idempotent methods only.',
  ),
  f('Available', 'Circuit breakers', 'One per upstream, per instance.'),
  f(
    'Available',
    'Metrics and dashboard',
    'Prometheus metrics with bounded labels and a read-only dashboard.',
  ),
  f(
    'Experimental',
    'Load balancing and health checks',
    'Several targets per upstream with ejection and probes.',
  ),
  f('Experimental', 'Redis token leasing', 'Opt-in batching of rate-limit calls to Redis.'),
  f(
    'Experimental',
    'Distributed tracing',
    'Opt-in trace context and export, not yet run against a collector.',
  ),
  f(
    'Experimental',
    'Live playground (self-run)',
    'Try the behaviour against a real gateway with mock upstreams.',
  ),
  f('Experimental', 'CLI, OpenAPI and MCP', 'Tooling around the read-only admin API, unpublished.'),
  f(
    'Planned',
    'Releases and published images',
    'Versioned downloads instead of building yourself.',
  ),
  f('Planned', 'Built-in TLS', 'Today a proxy in front terminates TLS.'),
  f('Planned', 'Configuration reload', 'Today a change needs a restart.'),
];

export const limitations: string[] = [
  'Circuit breakers, cache and statistics are per instance.',
  'Configuration is a static YAML file; changing it needs a restart.',
  'The Redis command timeout defaults to 350 ms, so a hung Redis is noticed after up to that long.',
  'No TLS termination, no WebSockets, HTTP/1.1 only.',
  'The admin API is read-only.',
  'Single-instance capacity has not been measured, and no Linux figures are published.',
];

export const stages: { name: string; detail: string; module: string }[] = [
  {
    name: 'Validate and match',
    detail: 'Malformed requests and unknown routes stop here.',
    module: 'apps/gateway',
  },
  {
    name: 'Authenticate',
    detail: 'The API key is hashed and compared with stored digests.',
    module: 'apps/gateway',
  },
  {
    name: 'Rate limit',
    detail: 'Runs before the cache, so a cache hit cannot bypass a limit. Redis is optional.',
    module: 'packages/rate-limiter',
  },
  {
    name: 'Cache lookup',
    detail: 'A hit returns at once; concurrent misses share one fill.',
    module: 'packages/cache',
  },
  {
    name: 'Circuit breaker',
    detail: 'An open breaker answers 503 without calling the upstream.',
    module: 'packages/reliability',
  },
  {
    name: 'Upstream call',
    detail: 'Timeouts and bounded retries happen inside one deadline.',
    module: 'packages/reliability',
  },
  {
    name: 'Record',
    detail: 'Metrics and one log line on every exit path.',
    module: 'packages/observability',
  },
];

export const listeners: [port: string, purpose: string][] = [
  ['8080', 'Public: proxy only'],
  ['9090', 'Admin: read-only API and dashboard, bearer token'],
  ['9091', 'Operations: health, readiness and metrics, bound to 127.0.0.1'],
];
