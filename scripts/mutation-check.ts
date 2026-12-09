/**
 * Curated mutation suite: each entry re-introduces a specific bug the test suite must catch.
 * For every mutation the target tests must first PASS unmutated (baseline) and then FAIL mutated
 * ("killed"). A surviving mutation, a missing pattern or a red baseline fails the run.
 *
 *   pnpm test:mutations            (Redis mutations need Docker; REQUIRE_REDIS_TESTS=1 is set for them)
 *   pnpm test:mutations retry-post (only mutations whose id contains the filter)
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

interface Mutation {
  id: string;
  /** Why this matters (ADR reference). */
  guards: string;
  file: string;
  find: string;
  replace: string;
  /** Test files or directories that must catch it. */
  tests: string[];
  redis?: boolean;
}

const NON_ATOMIC_CONSUME = `    // MUTATION: non-atomic read-modify-write instead of the Lua script.
    const k = redisBucketKey(key);
    const [t, ts] = await this.#redis.hmget(k, 'tokens', 'ts');
    const now = Date.now();
    let tokens = t === null || ts === null ? policy.capacity : Math.min(policy.capacity, Number(t) + ((now - Number(ts)) / 1000) * policy.refillRatePerSecond);
    const allowed = tokens >= 1;
    if (allowed) tokens -= 1;
    await this.#redis.hset(k, 'tokens', String(tokens), 'ts', String(now));
    return decisionFromTokens(allowed, tokens, policy);
`;

const MUTATIONS: Mutation[] = [
  {
    id: 'dot-segments-allowed',
    guards: 'ADR-0019: dot segments must be rejected before routing',
    file: 'apps/gateway/src/routing/request-target.ts',
    find: "    if (decodedDots === '.' || decodedDots === '..') {",
    replace: '    if (false) {',
    tests: ['apps/gateway/src/routing', 'apps/gateway/test/proxy.test.ts'],
  },
  {
    id: 'api-key-forwarded',
    guards: 'ADR-0021: X-API-Key must never reach the upstream',
    file: 'apps/gateway/src/proxy/headers.ts',
    find: "  'x-api-key',\n",
    replace: '',
    tests: ['apps/gateway/src/proxy', 'apps/gateway/test/proxy.test.ts'],
  },
  {
    id: 'xff-trusted-from-anyone',
    guards: 'ADR-0021: X-Forwarded-For only from trusted proxies',
    file: 'apps/gateway/src/proxy/client-address.ts',
    find: 'if (!trusted.has(peer) ||',
    replace: 'if (false ||',
    tests: ['apps/gateway/src/proxy', 'apps/gateway/test/phase2-hardening.test.ts'],
  },
  {
    id: 'expired-keys-accepted',
    guards: 'ADR-0031: expired keys must be rejected',
    file: 'apps/gateway/src/auth/authenticator.ts',
    find: '    if (entry.expiresAtMs !== undefined && this.#now() >= entry.expiresAtMs) {',
    replace: '    if (false) {',
    tests: ['apps/gateway/src/auth', 'apps/gateway/test/phase2-hardening.test.ts'],
  },
  {
    id: 'one-bucket-for-everyone',
    guards: 'ADR-0032: budgets are per route and per caller',
    file: 'apps/gateway/src/app.ts',
    find: 'limiter.consume(`${match.route.id}:${subject}`',
    replace: 'limiter.consume(`${match.route.id}`',
    tests: ['apps/gateway/test/auth-ratelimit.test.ts'],
  },
  {
    id: 'never-429',
    guards: 'ADR-0032: an empty bucket rejects with 429',
    file: 'apps/gateway/src/app.ts',
    find: "        throw new GatewayError('RATE_LIMIT_EXCEEDED');",
    replace: '        // mutated',
    tests: ['apps/gateway/test/auth-ratelimit.test.ts'],
  },
  {
    id: 'rate-headers-on-success-only',
    guards: 'ADR-0032: limit headers on every response after the limit check',
    file: 'apps/gateway/src/app.ts',
    find: '      void reply.headers(rateHeaders);',
    replace: '',
    tests: ['apps/gateway/test/phase2-hardening.test.ts'],
  },
  {
    id: 'unbounded-buckets',
    guards: 'ADR-0032: local bucket store is capped',
    file: 'packages/rate-limiter/src/local-limiter.ts',
    find: 'if (this.#buckets.size >= this.#maxBuckets) this.#evictLeastRecentlyUsed();',
    replace: '',
    tests: ['packages/rate-limiter/src', 'apps/gateway/test/phase2-hardening.test.ts'],
  },
  {
    id: 'retry-post',
    guards: 'ADR-0033: only GET/HEAD/OPTIONS are retried',
    file: 'packages/reliability/src/retry.ts',
    find: "new Set(['GET', 'HEAD', 'OPTIONS'])",
    replace: "new Set(['GET', 'HEAD', 'OPTIONS', 'POST'])",
    tests: ['packages/reliability', 'apps/gateway/test/reliability.test.ts'],
  },
  {
    id: 'breaker-ignored-between-retries',
    guards: 'ADR-0024/0033: the breaker is checked before every attempt',
    file: 'apps/gateway/src/proxy/proxy-service.ts',
    find: '    const next = breaker.tryAcquire();',
    replace:
      '    const next = { allowed: true as const, permit: { success() {}, failure() {}, release() {} } };',
    tests: ['apps/gateway/test/reliability.test.ts'],
  },
  {
    id: 'upstream-4xx-counted',
    guards: 'ADR-0024: upstream 4xx never count as breaker failures',
    file: 'apps/gateway/src/proxy/proxy-service.ts',
    find: '      const failureStatus = upstream.config.circuitBreaker.failureStatuses.includes(\n',
    replace:
      '      const failureStatus = response.statusCode >= 400 || upstream.config.circuitBreaker.failureStatuses.includes(\n',
    tests: ['apps/gateway/test/reliability.test.ts'],
  },
  {
    id: 'no-deadline-precheck',
    guards: 'ADR-0033: fail fast when the backoff would overrun the deadline',
    file: 'apps/gateway/src/proxy/proxy-service.ts',
    find: '    if (performance.now() + delay >= deadlineAt) return undefined;',
    replace: '',
    tests: ['apps/gateway/test/reliability.test.ts'],
  },
  {
    id: 'cache-ignores-client',
    guards: 'ADR-0035: auth-route cache entries are partitioned by client',
    file: 'packages/cache/src/policy.ts',
    find: "return policy.scope === 'shared' || clientId === undefined ? 'shared' : `client:${clientId}`;",
    replace: "return 'shared';",
    tests: ['packages/cache', 'apps/gateway/test/cache.test.ts'],
  },
  {
    id: 'cache-stores-private',
    guards: 'ADR-0009/0036: Cache-Control private responses are never stored',
    file: 'packages/cache/src/policy.ts',
    find: "['no-store', 'no-cache', 'private']",
    replace: "['no-store', 'no-cache']",
    tests: ['packages/cache', 'apps/gateway/test/cache.test.ts'],
  },
  {
    id: 'cache-stores-set-cookie',
    guards: 'ADR-0036: responses that set cookies are personalized and never stored',
    file: 'packages/cache/src/policy.ts',
    find: "  if (headers['set-cookie'] !== undefined) return { storable: false, reason: 'set-cookie' };\n",
    replace: '',
    tests: ['packages/cache', 'apps/gateway/test/cache.test.ts'],
  },
  {
    id: 'cache-with-forwarded-authorization',
    guards: 'ADR-0035: forwarded Authorization always bypasses the cache',
    file: 'packages/cache/src/policy.ts',
    find: "  if (forwardsAuthorization && headers['authorization'] !== undefined)\n    return 'authorization-forwarded';\n",
    replace: '',
    tests: ['packages/cache', 'apps/gateway/test/cache.test.ts'],
  },
  {
    id: 'cache-with-cookie',
    guards: 'ADR-0069: a request carrying a Cookie never reads or fills the shared cache',
    file: 'packages/cache/src/policy.ts',
    find: "  if (headers['cookie'] !== undefined) return 'cookie';\n",
    replace: '',
    tests: ['packages/cache', 'apps/gateway/test/cache.test.ts'],
  },
  {
    id: 'cache-ignores-age',
    guards: 'ADR-0036 review: entries never outlive upstream freshness (Age is subtracted)',
    file: 'packages/cache/src/policy.ts',
    find: '  const ttlSeconds = Math.min(policy.ttlSeconds, lifetime ?? Infinity) - age;',
    replace: '  const ttlSeconds = Math.min(policy.ttlSeconds, lifetime ?? Infinity);',
    tests: ['packages/cache', 'apps/gateway/test/cache.test.ts'],
  },
  {
    id: 'cache-ignores-expires',
    guards: 'ADR-0036 review: Expires bounds freshness when max-age is absent',
    file: 'packages/cache/src/policy.ts',
    find: "    const expires = first(headers['expires']);",
    replace: '    const expires = undefined as string | undefined;',
    tests: ['packages/cache', 'apps/gateway/test/cache.test.ts'],
  },
  {
    id: 'cache-ignores-response-pragma',
    guards: 'ADR-0036 review: Pragma: no-cache prohibits storage without Cache-Control',
    file: 'packages/cache/src/policy.ts',
    find: "  if (headers['cache-control'] === undefined && /no-cache/i.test(first(headers['pragma']) ?? '')) {",
    replace: '  if (false) {',
    tests: ['packages/cache'],
  },
  {
    id: 'cache-stores-incomplete-body',
    guards: 'ADR-0036 review: a body whose upstream stream failed is never stored',
    file: 'apps/gateway/src/proxy/proxy-service.ts',
    find: '      if (error instanceof Error) {\n        permit?.failure();',
    replace:
      '      if (error instanceof Error) {\n        if (sink !== undefined && !overflow) sink.complete(Buffer.concat(collected));\n        permit?.failure();',
    tests: ['apps/gateway/test/cache.test.ts'],
  },
  {
    id: 'metrics-unbounded-route-label',
    guards: 'ADR-0036: metric labels come only from bounded sets',
    file: 'packages/observability/src/metrics.ts',
    find: "    return id !== undefined && this.#routes.has(id) ? id : 'unmatched';",
    replace: "    return id ?? 'unmatched';",
    tests: ['packages/observability'],
  },
  {
    id: 'stats-reservoir-first-512-only',
    guards: 'plan §2.1: the reservoir keeps sampling after it is full (no first-512 bias)',
    file: 'packages/observability/src/stats-window.ts',
    find: '    if (j < RESERVOIR_SIZE) this.samples[base + j] = ms;',
    replace: '',
    tests: ['packages/observability'],
  },
  {
    id: 'stats-unweighted-window-merge',
    guards: 'plan §2.1: window percentiles weight each bucket by its traffic',
    file: 'packages/observability/src/stats-window.ts',
    find: '    const weight = seen / held;',
    replace: '    const weight = 1;',
    tests: ['packages/observability'],
  },
  {
    id: 'stats-raw-count-instead-of-ess',
    guards: 'plan §2.1: window confidence uses the effective sample size, not the retained count',
    file: 'packages/observability/src/stats-window.ts',
    find: '  const kish = effectiveSampleSize(weighted.map((s) => s.weight));',
    replace: '  const kish = weighted.length;',
    tests: ['packages/observability'],
  },
  {
    id: 'stats-zero-fill-before-start',
    guards: 'plan §2.4: time before the process started is omitted, not zero-filled',
    file: 'packages/observability/src/stats-window.ts',
    find: '    const oldest = Math.max(current - (BUCKET_COUNT - 1) * BUCKET_MS, firstCollecting);',
    replace: '    const oldest = current - (BUCKET_COUNT - 1) * BUCKET_MS;',
    tests: ['packages/observability'],
  },
  {
    id: 'stats-slot-reuse-leaks-counts',
    guards: 'plan §2: a reused ring slot starts from zero',
    file: 'packages/observability/src/stats-window.ts',
    find: '      this.counters.fill(0, index * this.width, (index + 1) * this.width);\n',
    replace: '',
    tests: ['packages/observability'],
  },
  {
    id: 'stats-rps-ignores-real-duration',
    guards: 'plan §2.3: rates divide by the real covered time',
    file: 'packages/observability/src/stats-window.ts',
    find: '    return Math.max(0, end - Math.max(start, this.#startedAt));',
    replace: '    return BUCKET_MS;',
    tests: ['packages/observability'],
  },
  {
    id: 'stats-bypass-in-hit-ratio',
    guards: 'plan §2.3: cache bypasses never enter the hit-ratio denominator',
    file: 'packages/observability/src/stats-math.ts',
    find: '    cacheHitRatio: ratio(c.cache.hit, lookups),',
    replace: '    cacheHitRatio: ratio(c.cache.hit, lookups + c.cache.bypass),',
    tests: ['packages/observability'],
  },
  {
    id: 'stats-zero-instead-of-null',
    guards: 'plan §2.3: a rate without a denominator is null, never 0',
    file: 'packages/observability/src/stats-math.ts',
    find: '  return denominator === 0 ? null : numerator / denominator;',
    replace: '  return denominator === 0 ? 0 : numerator / denominator;',
    tests: ['packages/observability'],
  },
  {
    id: 'stats-aborted-attempts-count-as-failures',
    guards: 'plan §2.3/ADR-0024: aborted attempts are neutral in the failure rate',
    file: 'packages/observability/src/stats-math.ts',
    find: '    upstreamFailureRate: ratio(c.attempts.failure, decidedAttempts),',
    replace: '    upstreamFailureRate: ratio(c.attempts.failure, allAttempts),',
    tests: ['packages/observability'],
  },
  {
    id: 'stats-confidence-old-tail-rule',
    guards:
      'ADR-0038 review 2: confidence needs the exact order-statistic threshold, not 5 tail samples',
    file: 'packages/observability/src/stats-math.ts',
    find: '  const enough = effective >= input.threshold;',
    replace: '  const enough = effective * (1 - input.q) >= 5;',
    tests: ['packages/observability'],
  },
  {
    id: 'stats-kish-only-window',
    guards:
      'ADR-0038 review 2: Kish alone misses heterogeneous buckets; the stratified bound must apply',
    file: 'packages/observability/src/stats-window.ts',
    find: '    const effectiveSamples = Math.min(kish, stratifiedEffectiveSamples(strata, q));',
    replace: '    const effectiveSamples = kish + 0 * stratifiedEffectiveSamples(strata, q);',
    tests: ['packages/observability'],
  },
  {
    id: 'stats-window-labeled-adequate',
    guards:
      'ADR-0038 review 2: a window merge has no exact guarantee, so it is at most "approximate"',
    file: 'packages/observability/src/stats-math.ts',
    find: "    confidence: !enough ? 'low' : input.scope === 'bucket' ? 'adequate' : 'approximate',",
    replace: "    confidence: !enough ? 'low' : 'adequate',",
    tests: ['packages/observability'],
  },
  {
    id: 'stats-normal-approximation-p99',
    guards:
      'ADR-0038 review 2: the normal approximation (1,522) gives only 94 % exact coverage at p99',
    file: 'packages/admin-contract/src/constants.ts',
    find: '  p99: 1707,',
    replace: '  p99: 1522,',
    tests: ['packages/observability'],
  },
  {
    id: 'stats-normal-approximation-p95',
    guards: 'ADR-0038 review 2: p95 = 457 dips below the coverage target before 484',
    file: 'packages/admin-contract/src/constants.ts',
    find: '  p95: 484,',
    replace: '  p95: 457,',
    tests: ['packages/observability'],
  },
  {
    id: 'stats-time-can-run-backwards',
    guards: 'ADR-0038 review: window time never runs backwards, so stale slots are never reused',
    file: 'packages/observability/src/stats-window.ts',
    find: '    this.#last = Math.max(this.#last, t);',
    replace: '    this.#last = t;',
    tests: ['packages/observability'],
  },
  {
    id: 'stats-counters-wrap',
    guards: 'ADR-0038 review: counters saturate at 2^32 - 1 instead of wrapping',
    file: 'packages/observability/src/stats-window.ts',
    find: '    this.counters[at] = Math.min(UINT32_MAX, (this.counters[at] ?? 0) + amount);',
    replace: '    this.counters[at] = (this.counters[at] ?? 0) + amount;',
    tests: ['packages/observability'],
  },
  {
    id: 'redis-non-atomic',
    guards: 'ADR-0005/0034: one atomic script decides; concurrent callers cannot double-spend',
    file: 'packages/rate-limiter/src/redis-limiter.ts',
    find: '    const args = [redisBucketKey(key), String(policy.capacity), String(policy.refillRatePerSecond)];\n',
    replace: NON_ATOMIC_CONSUME,
    tests: ['packages/rate-limiter/test', 'apps/gateway/test/redis.test.ts'],
    redis: true,
  },
  {
    id: 'redis-ttl-without-margin',
    guards: 'ADR-0034 review: buckets must never expire before refilling',
    file: 'packages/rate-limiter/src/redis-script.ts',
    find: "redis.call('PEXPIRE', KEYS[1], math.ceil((capacity - tokens) / rate * 1000) + 1000)\nreturn { allowed, tostring(tokens) }",
    replace:
      "redis.call('PEXPIRE', KEYS[1], math.ceil((capacity - tokens) / rate * 1000))\nreturn { allowed, tostring(tokens) }",
    tests: ['packages/rate-limiter/test'],
    redis: true,
  },
  {
    id: 'fail-open-unlimited',
    guards: 'ADR-0034: fail-open falls back to bounded local buckets',
    file: 'packages/rate-limiter/src/resilient-limiter.ts',
    find: 'return { ...this.#fallback.consumeSync(key, policy), degraded: true };',
    replace:
      'return { allowed: true, limit: policy.capacity, remaining: policy.capacity, retryAfterMs: 0, resetAfterMs: 0, degraded: true };',
    tests: ['packages/rate-limiter/src', 'apps/gateway/test/redis.test.ts'],
    redis: true,
  },
  {
    id: 'admin-auth-skipped-for-one-route',
    guards: 'plan §5: every admin route goes through the one Bearer-auth hook',
    file: 'apps/gateway/src/admin/admin-server.ts',
    find: '    if (verifier.verify(request.headers.authorization)) {',
    replace:
      "    if (request.url === '/admin/api/cache' || verifier.verify(request.headers.authorization)) {",
    tests: ['apps/gateway/test/admin.test.ts'],
  },
  {
    id: 'admin-short-token-accepted',
    guards: 'plan §5: startup fails on an ADMIN_TOKEN shorter than 32 characters',
    file: 'apps/gateway/src/admin/admin-token.ts',
    find: '    if (token.length < MIN_ADMIN_TOKEN_LENGTH) {',
    replace: '    if (token.length < 8) {',
    tests: ['apps/gateway/test/admin.test.ts'],
  },
  {
    id: 'admin-any-scheme-accepted',
    guards: 'ADR-0020: only `Authorization: Bearer <token>` authenticates',
    file: 'apps/gateway/src/admin/admin-token.ts',
    find: '    const match = /^Bearer ([^\\s]+)$/i.exec(authorization.trim());',
    replace: '    const match = /^(?:\\S+ )?([^\\s]+)$/i.exec(authorization.trim());',
    tests: ['apps/gateway/test/admin.test.ts'],
  },
  {
    id: 'admin-stats-without-token',
    guards: 'plan §2.2: the stats window is allocated only with the admin listener',
    file: 'apps/gateway/src/app.ts',
    find: '    verifier === undefined\n      ? undefined\n      : new StatsWindow({',
    replace: '    false\n      ? undefined\n      : new StatsWindow({',
    tests: ['apps/gateway/test/admin.test.ts'],
  },
  {
    id: 'admin-attempts-not-recorded',
    guards: 'plan §5: upstream attempt numbers in the admin API match socket traffic',
    file: 'apps/gateway/src/app.ts',
    find: '      stats?.recordAttempt({',
    replace: '      void ({',
    tests: ['apps/gateway/test/admin.test.ts'],
  },
  {
    id: 'admin-abort-counted-as-request',
    guards: 'plan §2.3: an aborted request is counted as aborted, without status or latency',
    file: 'apps/gateway/src/app.ts',
    find: "    if (code === 'CLIENT_ABORTED') stats.recordAborted(routeId);",
    replace: "    if (code === 'never') stats.recordAborted(routeId);",
    tests: ['apps/gateway/test/admin.test.ts'],
  },
  {
    id: 'ui-symlink-escapes-root',
    guards: 'plan §5: a resolved file must stay inside the real UI root (symlinks followed)',
    file: 'apps/gateway/src/admin/static-ui.ts',
    find: '    if (!real.startsWith(root + sep)) return undefined;',
    replace: "    if (!real.startsWith('/')) return undefined;",
    tests: ['apps/gateway/test/admin-ui.test.ts'],
  },
  {
    id: 'ui-segment-checks-skipped',
    guards: 'plan §5: decoded UI path segments never contain separators, NUL or a leading dot',
    file: 'apps/gateway/src/admin/static-ui.ts',
    find: "        if (segment === '' || /[/\\\\\\0]/.test(segment) || segment.startsWith('.')) {",
    replace: "        if (segment === '') {",
    tests: ['apps/gateway/test/admin-ui.test.ts'],
  },
  {
    id: 'ui-any-file-type',
    guards: 'plan §5: only allow-listed file types are served from the build',
    file: 'apps/gateway/src/admin/static-ui.ts',
    find: '    const contentType = CONTENT_TYPES[extname(relative).toLowerCase()];',
    replace:
      "    const contentType = CONTENT_TYPES[extname(relative).toLowerCase()] ?? 'application/octet-stream';",
    tests: ['apps/gateway/test/admin-ui.test.ts'],
  },
  {
    id: 'ui-missing-asset-gets-index',
    guards: 'plan §5: a missing asset is a 404, never the HTML page',
    file: 'apps/gateway/src/admin/static-ui.ts',
    find: "    if (extname(requested) === '') {",
    replace: "    if (requested !== '') {",
    tests: ['apps/gateway/test/admin-ui.test.ts'],
  },
  {
    id: 'ui-everything-immutable',
    guards: 'plan §5: only hashed assets are cached forever; index.html is revalidated',
    file: 'apps/gateway/src/admin/static-ui.ts',
    find: '    const hashed = relative.startsWith(`assets${sep}`);',
    replace: "    const hashed = relative !== '';",
    tests: ['apps/gateway/test/admin-ui.test.ts'],
  },
  {
    id: 'ui-exemption-by-url',
    guards: 'ADR-0037: the token exemption follows the matched route, not the URL prefix',
    file: 'apps/gateway/src/admin/admin-server.ts',
    find: '    if (request.routeOptions.config.public === true) {\n      done();',
    replace: "    if (request.url.startsWith('/admin/ui')) {\n      done();",
    tests: ['apps/gateway/test/admin-ui.test.ts'],
  },
  {
    id: 'dashboard-token-in-localstorage',
    guards: 'ADR-0037: the admin token lives in sessionStorage only',
    file: 'apps/dashboard/src/auth/token-store.ts',
    find: 'export function createTokenStore(storage: () => Storage = () => window.sessionStorage): TokenStore {',
    replace:
      'export function createTokenStore(storage: () => Storage = () => window.localStorage): TokenStore {',
    tests: ['apps/dashboard'],
  },
  {
    id: 'dashboard-client-skips-validation',
    guards: 'plan §6: every admin API response is validated with the shared contract',
    file: 'apps/dashboard/src/api/client.ts',
    find: '    const parsed = schema.safeParse(body);',
    replace:
      '    const parsed = { success: true as const, data: body as T, error: undefined as never };',
    tests: ['apps/dashboard'],
  },
  {
    id: 'dashboard-gate-accepts-unverified',
    guards: 'ADR-0037: the token gate verifies a token against the API before keeping it',
    file: 'apps/dashboard/src/app/TokenGate.tsx',
    find: '      await connect(candidate).stats();',
    replace: '      connect(candidate);',
    tests: ['apps/dashboard'],
  },
  {
    id: 'dashboard-401-shown-as-error',
    guards: 'plan §4: a rejected token returns to the gate instead of showing an error',
    file: 'apps/dashboard/src/api/use-poll.ts',
    find: "        if (apiError.kind === 'unauthorized') {",
    replace: "        if (apiError.kind === 'never') {",
    tests: ['apps/dashboard'],
  },
  {
    id: 'site-benchmark-tables-dropped',
    guards: 'ADR-0062: the prerendered performance page carries its tables',
    file: 'apps/site/src/pages.tsx',
    find: '        {tables.map((t) => (',
    replace: '        {tables.slice(0, 0).map((t) => (',
    tests: ['apps/site/src/site.test.ts'],
  },
  {
    id: 'site-label-missing',
    guards: 'ADR-0061: every listed feature shows its status label',
    file: 'apps/site/src/pages.tsx',
    find: '<span className={`label label-${f.label.toLowerCase()}`}>{f.label}</span>',
    replace: '<span className={`label label-${f.label.toLowerCase()}`} />',
    tests: ['apps/site/src/site.test.ts'],
  },
  {
    id: 'site-forbidden-claim-allowed',
    guards: 'ADR-0061: the check rejects unsupported claims',
    file: 'scripts/check-site-html.ts',
    find: 'if (found !== undefined) fail(`forbidden claim "${found}"`);',
    replace: "if (found === '') fail('forbidden claim');",
    tests: ['apps/site/src/site.test.ts'],
  },
  {
    id: 'bundle-dynamic-imports-initial',
    guards: 'plan §3: lazy chunks count toward the total budget, not the initial one',
    file: 'scripts/check-bundle.ts',
    find: '    for (const imported of chunk.imports ?? []) visit(imported);',
    replace:
      '    for (const imported of [...(chunk.imports ?? []), ...(chunk.dynamicImports ?? [])]) visit(imported);',
    tests: ['scripts/check-bundle.test.ts'],
  },
  {
    id: 'bundle-inline-script-allowed',
    guards: 'ADR-0040: the build check rejects inline scripts the CSP would block',
    file: 'scripts/check-bundle.ts',
    find: "    if (!/\\bsrc\\s*=/.test(attributes) || (match[2] ?? '').trim() !== '') {",
    replace: "    if (attributes === 'never') {",
    tests: ['scripts/check-bundle.test.ts'],
  },
  {
    id: 'chart-gaps-as-zeros',
    guards: 'plan §4: buckets without data are gaps, never zeros',
    file: 'apps/dashboard/src/data/chart-data.ts',
    find: '    return { t: slice.start, notes, p50: p50.value, p95: p95.value, p99: p99.value };',
    replace:
      '    return { t: slice.start, notes, p50: p50.value ?? 0, p95: p95.value ?? 0, p99: p99.value ?? 0 };',
    tests: ['apps/dashboard'],
  },
  {
    id: 'chart-ratio-not-percent',
    guards: 'plan §4: ratios are charted as percentages with a % axis',
    file: 'apps/dashboard/src/data/chart-data.ts',
    find: "    const value = raw === null ? null : options.unit === '%' ? raw * 100 : raw;",
    replace: '    const value = raw;',
    tests: ['apps/dashboard'],
  },
  {
    id: 'chart-hit-ratio-counts-bypass',
    guards: 'plan §2.3: cache bypasses are not lookups, in charts too',
    file: 'apps/dashboard/src/data/chart-data.ts',
    find: 'b.counters.cache.hit + b.counters.cache.miss + b.counters.cache.coalesced,',
    replace:
      'b.counters.cache.hit + b.counters.cache.miss + b.counters.cache.coalesced + b.counters.cache.bypass,',
    tests: ['apps/dashboard'],
  },
  {
    id: 'poll-stale-after-one-miss',
    guards: 'plan §4: the stale banner appears after 2 missed polls',
    file: 'apps/dashboard/src/api/use-poll.ts',
    find: '    stale: data !== undefined && misses >= STALE_AFTER_MISSES,',
    replace: '    stale: data !== undefined && misses >= 1,',
    tests: ['apps/dashboard'],
  },
  {
    id: 'poll-ignores-pause',
    guards: 'plan §6: pausing stops polling',
    file: 'apps/dashboard/src/api/use-poll.ts',
    find: '        if (!pausedRef.current) setTick((t) => t + 1);',
    replace: '        setTick((t) => t + 1);',
    tests: ['apps/dashboard'],
  },
  {
    id: 'poll-continues-after-401',
    guards: 'plan §4: a rejected token stops polling and returns to the gate',
    file: 'apps/dashboard/src/api/use-poll.ts',
    find: '          unauthorized();\n          return;',
    replace: '          unauthorized();',
    tests: ['apps/dashboard'],
  },
  {
    id: 'kpi-hides-low-confidence',
    guards: 'ADR-0038: low-confidence percentiles are shown with their label and n',
    file: 'apps/dashboard/src/app/Kpi.tsx',
    find: "  if (p.value === null || p.confidence === 'adequate') return undefined;",
    replace: "  if (p.value === null || p.confidence !== 'none') return undefined;",
    tests: ['apps/dashboard'],
  },
  {
    id: 'nav-without-url',
    guards: 'plan §6: each screen has a real URL (reload and back work)',
    file: 'apps/dashboard/src/app/navigation.ts',
    find: "    if (pathOf(id) !== window.location.pathname) window.history.pushState(null, '', pathOf(id));",
    replace: '    void pathOf;',
    tests: ['apps/dashboard'],
  },
  {
    id: 'zod-not-jitless',
    guards: 'ADR-0043: Zod must not probe eval, which the strict CSP reports as a violation',
    file: 'apps/dashboard/src/zod-config.ts',
    find: 'z.config({ jitless: true });',
    replace: 'z.config({});',
    tests: ['apps/dashboard/src/main.test.ts'],
  },
  {
    id: 'mock-fail-times-off-by-one',
    guards: 'real-data plan §2: _failTimes fails exactly n requests per key (F2/F3 depend on it)',
    file: 'examples/mock-upstreams/src/server.ts',
    find: '&& counter.next(key) < failTimes) {',
    replace: '&& counter.next(key) <= failTimes) {',
    tests: ['examples/mock-upstreams'],
  },
  {
    id: 'bench-interval-no-tolerance',
    guards: 'plan §3a: the K5/K8 interval is widened by the measured first/last request durations',
    file: 'scripts/bench-report.ts',
    find: '    capacity + Math.floor((ratePerSecond * Math.max(0, spanMs - first.durationMs)) / 1000);',
    replace: '    capacity + Math.floor((ratePerSecond * spanMs) / 1000);',
    tests: ['scripts/bench-report.test.ts'],
  },
  {
    id: 'bench-bypass-ignored',
    guards: 'plan §3a: K4 fails on any cache bypass',
    file: 'scripts/bench-report.ts',
    find: "      gates.push(equal('no bypass', bypass, 0, 'k6 BYPASS', 'expected'));",
    replace: "      gates.push(equal('no bypass', 0, 0, 'k6 BYPASS', 'expected'));",
    tests: ['scripts/bench-report.test.ts'],
  },
  {
    id: 'bench-missing-value-rendered',
    guards: 'plan §5: a report with a missing measured value is never written',
    file: 'scripts/bench-report.ts',
    find: '  if (!Number.isFinite(value)) throw new Error(`missing measured value: ${label}`);',
    replace: "  if (!Number.isFinite(value)) return 'n/a';",
    tests: ['scripts/bench-report.test.ts'],
  },
  {
    id: 'q13-upstream-gate-ignored',
    guards: 'Q13 plan §3: k6 MISS count must equal the upstream calls the mock received',
    file: 'scripts/bench-report.ts',
    find: "      gates.push(equal('k6 MISS = upstream calls (mock /_stats)', misses, upstream, 'k6', 'mock'));",
    replace:
      "      gates.push(equal('k6 MISS = upstream calls (mock /_stats)', misses, misses, 'k6', 'mock'));",
    tests: ['scripts/bench-report.test.ts'],
  },
  {
    id: 'q13-rule-or-instead-of-and',
    guards: 'Q13 plan §4: implement only if amplification AND (in-flight OR memory) are met',
    file: 'scripts/bench-report.ts',
    find: '    implement: ampRow?.met === true && (inFlightRow?.met === true || memRow?.met === true),',
    replace:
      '    implement: ampRow?.met === true || inFlightRow?.met === true || memRow?.met === true,',
    tests: ['scripts/bench-report.test.ts'],
  },
  {
    id: 'dedup-fill-never-freed',
    guards: 'ADR-0050: settling removes the fill, so no key stays "in flight" forever',
    file: 'packages/cache/src/inflight-fills.ts',
    find: '      this.#fills.delete(key);',
    replace: '      void key;',
    tests: ['packages/cache/src/inflight-fills.test.ts'],
  },
  {
    id: 'dedup-waiter-limit-ignored',
    guards: 'ADR-0050: waiters per key are bounded',
    file: 'packages/cache/src/inflight-fills.ts',
    find: '    if (fill.waiters.size >= this.#maxWaitersPerKey)',
    replace: '    if (fill.waiters.size < 0)',
    tests: ['packages/cache/src/inflight-fills.test.ts'],
  },
  {
    id: 'dedup-cancelled-waiter-kept',
    guards: 'ADR-0050: a waiter that gives up (deadline or client) frees its slot',
    file: 'packages/cache/src/inflight-fills.ts',
    find: '        fill.waiters.delete(done);',
    replace: '',
    tests: ['packages/cache/src/inflight-fills.test.ts'],
  },
  {
    id: 'dedup-key-ignores-client',
    guards:
      'ADR-0050: coalescing uses the cache key, so it never crosses clients on per-client routes',
    file: 'apps/gateway/src/app.ts',
    find: '            const joined = fills.join(key, request.id);',
    replace: '            const joined = fills.join(match.route.id, request.id);',
    tests: ['apps/gateway/test/coalesce.test.ts'],
  },
  {
    id: 'dedup-coalesced-counted-as-hit',
    guards: 'ADR-0050 D1: a coalesced response is its own result and never inflates the hit count',
    file: 'apps/gateway/src/app.ts',
    find: "              metrics.cacheLookup(routeId, 'coalesced');",
    replace: "              metrics.cacheLookup(routeId, 'hit');",
    tests: ['apps/gateway/test/coalesce.test.ts'],
  },
  {
    id: 'dedup-non-storable-not-announced',
    guards:
      'ADR-0050: a non-storable response is never shared; waiters are told to fetch for themselves',
    file: 'apps/gateway/src/app.ts',
    find: "                settleFill?.({ stored: false, reason: 'not_storable' });",
    replace: '',
    tests: ['apps/gateway/test/coalesce.test.ts'],
  },
  {
    id: 'dedup-wait-extends-deadline',
    guards:
      'ADR-0050: time spent waiting counts against the route deadline (no second full timeout after a hand-off)',
    file: 'apps/gateway/src/app.ts',
    find: '        ...(waitedOnFill ? { startedAtMs } : {}),',
    replace: '',
    tests: ['apps/gateway/test/coalesce.test.ts'],
  },
  {
    id: 'dedup-leader-safety-net-removed',
    guards:
      'ADR-0050: a leader whose client leaves mid-body still ends its fill, so waiters hand off',
    file: 'apps/gateway/src/app.ts',
    find: '                  joined.settle({',
    replace: '                  void ({',
    tests: ['apps/gateway/test/coalesce.test.ts'],
  },
  {
    id: 'targets-ejected-still-picked',
    guards: 'ADR-0051: an ejected target gets no traffic',
    file: 'packages/reliability/src/target-set.ts',
    find: "          target.state === 'healthy' || (target.state === 'probing' && !target.probeInFlight),",
    replace: "          target.state !== 'zzz',",
    tests: ['packages/reliability/src/target-set.test.ts'],
  },
  {
    id: 'targets-probe-unbounded',
    guards: 'ADR-0051: a re-admitted target takes one probe at a time',
    file: 'packages/reliability/src/target-set.ts',
    find: "    const isProbe = target.state === 'probing' && !target.probeInFlight;",
    replace: '    const isProbe = false;',
    tests: ['packages/reliability/src/target-set.test.ts'],
  },
  {
    id: 'targets-neutral-counts-as-failure',
    guards: 'ADR-0051: client aborts and gateway 4xx never count against a target',
    file: 'packages/reliability/src/target-set.ts',
    find: "    if (outcome === 'neutral') return;",
    replace: "    if (outcome === 'neutral') outcome = 'failure';",
    tests: ['packages/reliability/src/target-set.test.ts'],
  },
  {
    id: 'targets-no-max-ejected-limit',
    guards: 'ADR-0051: never eject more than maxEjectedPercent, nor the last target',
    file: 'packages/reliability/src/target-set.ts',
    find: '    return ejected < limit && ejected < total - 1;',
    replace: '    return true;',
    tests: ['packages/reliability/src/target-set.test.ts'],
  },
  {
    id: 'targets-retry-reuses-failed',
    guards: 'ADR-0051: a retry avoids the target that just failed',
    file: 'packages/reliability/src/target-set.ts',
    find: '    const candidates = preferred.length > 0 ? preferred : usable;',
    replace: '    const candidates = usable;',
    tests: ['packages/reliability/src/target-set.test.ts'],
  },
  {
    id: 'targets-ejects-on-nonconsecutive',
    guards: 'ADR-0051: only consecutive failures eject; a success resets the count',
    file: 'packages/reliability/src/target-set.ts',
    find: "    if (outcome === 'success') {\n      target.consecutiveFailures = 0;",
    replace: "    if (outcome === 'success') {",
    tests: ['packages/reliability/src/target-set.test.ts'],
  },
  {
    id: 'targets-status-retry-same-target',
    guards: 'ADR-0051: a retry after a failed response lands on another target',
    file: 'apps/gateway/src/proxy/proxy-service.ts',
    find: '        discard(response);\n        ({ permit, target, index } = this.#begin(next, upstream, input.route.id, index));',
    replace:
      '        discard(response);\n        ({ permit, target, index } = this.#begin(next, upstream, input.route.id));',
    tests: ['apps/gateway/test/targets.test.ts'],
  },
  {
    id: 'targets-error-retry-same-target',
    guards: 'ADR-0051: a retry after a connection error or timeout lands on another target',
    file: 'apps/gateway/src/proxy/proxy-service.ts',
    find: '        if (next === undefined) throw result.error;\n        ({ permit, target, index } = this.#begin(next, upstream, input.route.id, index));',
    replace:
      '        if (next === undefined) throw result.error;\n        ({ permit, target, index } = this.#begin(next, upstream, input.route.id));',
    tests: ['apps/gateway/test/targets.test.ts'],
  },
  {
    id: 'targets-abort-counts-against-target',
    guards: 'ADR-0051: a client that gives up never counts against a target',
    file: 'apps/gateway/src/proxy/proxy-service.ts',
    find: "          settle('aborted', 'neutral', () => {",
    replace: "          settle('aborted', 'failure', () => {",
    tests: ['apps/gateway/test/targets.test.ts'],
  },
  {
    id: 'targets-lease-never-settled',
    guards: 'ADR-0051: every attempt settles its target lease, so failures can eject',
    file: 'apps/gateway/src/proxy/proxy-service.ts',
    find: '      lease.settle(targetOutcome);',
    replace: '      void targetOutcome;',
    tests: ['apps/gateway/test/targets.test.ts'],
  },
  {
    id: 'targets-ejection-clock-ignored',
    guards: 'ADR-0051: ejection ends on the injected reliability clock',
    file: 'apps/gateway/src/app.ts',
    find: '  const upstreams = new UpstreamRegistry(config.upstreams, {\n    ...(options.breakerClock === undefined ? {} : { now: options.breakerClock }),',
    replace: '  const upstreams = new UpstreamRegistry(config.upstreams, {',
    tests: ['apps/gateway/test/targets.test.ts'],
  },
  {
    id: 'health-check-verdict-ignored',
    guards: 'ADR-0051: active health check verdicts reach the target set',
    file: 'apps/gateway/src/proxy/upstream-registry.ts',
    find: '            selector.reportCheck(index, healthy);',
    replace: '            void healthy;',
    tests: ['apps/gateway/test/health-checks.test.ts'],
  },
  {
    id: 'health-check-no-hysteresis',
    guards: 'ADR-0051: one failed check must not flip a verdict (unhealthyThreshold)',
    file: 'packages/reliability/src/health-checker.ts',
    find: '    if (state.streak >= needed) {',
    replace: '    if (state.streak >= 1 || needed < 0) {',
    tests: ['packages/reliability/src/health-checker.test.ts'],
  },
  {
    id: 'health-check-overlapping-probes',
    guards: 'ADR-0051: at most one probe in flight per target',
    file: 'packages/reliability/src/health-checker.ts',
    find: '    if (state.inFlight) return;',
    replace: '    if (state.inFlight && state.streak < 0) return;',
    tests: ['packages/reliability/src/health-checker.test.ts'],
  },
  {
    id: 'health-check-not-stopped',
    guards: 'ADR-0051: health checks stop at shutdown',
    file: 'apps/gateway/src/proxy/upstream-registry.ts',
    find: '  #stopHealthChecks(): void {\n    for (const upstream of this.#upstreams.values()) upstream.checker?.stop();',
    replace:
      '  #stopHealthChecks(): void {\n    for (const upstream of this.#upstreams.values()) void upstream.checker;',
    tests: ['apps/gateway/test/health-checks.test.ts'],
  },
  {
    id: 'health-check-ignores-status',
    guards: 'ADR-0051: only a 2xx answer is healthy',
    file: 'apps/gateway/src/proxy/upstream-registry.ts',
    find: 'return response.statusCode >= 200 && response.statusCode < 300;',
    replace: 'return response.statusCode > 0;',
    tests: ['apps/gateway/test/health-checks.test.ts'],
  },
  {
    id: 'admin-targets-state-constant',
    guards: 'ADR-0051: the admin API reports the live target state',
    file: 'apps/gateway/src/proxy/upstream-registry.ts',
    find: '      state: snapshot.state,\n      inFlight: snapshot.inFlight,',
    replace: "      state: 'healthy' as const,\n      inFlight: snapshot.inFlight,",
    tests: ['apps/gateway/test/admin-targets.test.ts'],
  },
  {
    id: 'admin-targets-remaining-time',
    guards: 'ADR-0051: the admin API reports the time left of an ejection',
    file: 'apps/gateway/src/proxy/upstream-registry.ts',
    find: '          : Math.max(0, Math.ceil(snapshot.ejectedUntilMs - now)),',
    replace: '          : Math.max(0, Math.ceil(snapshot.ejectedUntilMs)),',
    tests: ['apps/gateway/test/admin-targets.test.ts'],
  },
  {
    id: 'coalesced-not-in-stats-window',
    guards: 'ADR-0050: coalesced requests reach the stats window (admin API, dashboard)',
    file: 'apps/gateway/src/app.ts',
    find: "              stats?.recordCacheLookup(routeId, 'coalesced');\n",
    replace: '',
    tests: ['apps/gateway/test/coalesce.test.ts'],
  },
  {
    id: 'coalesced-not-a-lookup',
    guards: 'ADR-0050: coalesced requests count in the lookup denominator of the hit ratio',
    file: 'packages/observability/src/stats-math.ts',
    find: 'const lookups = c.cache.hit + c.cache.miss + c.cache.coalesced;',
    replace: 'const lookups = c.cache.hit + c.cache.miss;',
    tests: ['packages/observability/src/stats-math.test.ts'],
  },
  {
    id: 'lease-uses-undeducted-token',
    guards: 'ADR-0053: an instance serves exactly the tokens it took from the shared bucket',
    file: 'packages/rate-limiter/src/leasing-limiter.ts',
    find: 'remaining: grant.granted,',
    replace: 'remaining: grant.granted + 1,',
    tests: ['packages/rate-limiter/src/leasing-limiter.test.ts'],
  },
  {
    id: 'lease-leftovers-not-returned',
    guards: 'ADR-0053: unused tokens of an expired lease go back to the shared bucket',
    file: 'packages/rate-limiter/src/leasing-limiter.ts',
    find: 'const give = previous === undefined ? 0 : previous.remaining;',
    replace: 'const give = 0;',
    tests: ['packages/rate-limiter/src/leasing-limiter.test.ts'],
  },
  {
    id: 'lease-returned-twice',
    guards: 'ADR-0053: tokens being returned are removed locally first (never counted twice)',
    file: 'packages/rate-limiter/src/leasing-limiter.ts',
    find: '    if (previous !== undefined) previous.remaining = 0;\n',
    replace: '',
    tests: ['packages/rate-limiter/src/leasing-limiter.test.ts'],
  },
  {
    id: 'lease-map-unbounded',
    guards: 'ADR-0053: the lease map is bounded',
    file: 'packages/rate-limiter/src/leasing-limiter.ts',
    find: '    this.#evict();\n  }\n\n  #localDenial',
    replace: '  }\n\n  #localDenial',
    tests: ['packages/rate-limiter/src/leasing-limiter.test.ts'],
  },
  {
    id: 'lease-without-opt-in',
    guards: 'ADR-0053: routes without rateLimit.lease are decided exactly',
    file: 'packages/rate-limiter/src/leasing-limiter.ts',
    find: 'const settings = policy.lease;\n    if (settings === undefined) return this.#fallback.consume(key, policy);',
    replace: 'const settings = policy.lease ?? { size: 5, ttlMs: 100 };',
    tests: ['packages/rate-limiter/src/leasing-limiter.test.ts'],
  },
  {
    id: 'lease-denials-not-cached',
    guards: 'ADR-0053: refused requests do not each cost a Redis call',
    file: 'packages/rate-limiter/src/leasing-limiter.ts',
    find: '      denyUntil: empty',
    replace: '      denyUntil: false && empty',
    tests: ['packages/rate-limiter/src/leasing-limiter.test.ts'],
  },
  {
    id: 'lease-no-single-flight',
    guards: 'ADR-0053: concurrent requests for one key share one Redis call',
    file: 'packages/rate-limiter/src/leasing-limiter.ts',
    find: '      if (pending !== undefined) {',
    replace: '      if (pending !== undefined && waits < 0) {',
    tests: ['packages/rate-limiter/src/leasing-limiter.test.ts'],
  },
  {
    id: 'lease-script-no-deduction',
    guards: 'ADR-0053: leased tokens are deducted from the shared bucket before use',
    file: 'packages/rate-limiter/src/redis-script.ts',
    find: 'local granted = math.min(want, math.floor(tokens))\ntokens = tokens - granted\n',
    replace: 'local granted = math.min(want, math.floor(tokens))\n',
    tests: ['packages/rate-limiter/test/redis-limiter.test.ts'],
    redis: true,
  },
  {
    id: 'lease-script-return-uncapped',
    guards: 'ADR-0053: returned tokens never lift the bucket above its capacity',
    file: 'packages/rate-limiter/src/redis-script.ts',
    find: 'tokens = math.min(capacity, tokens + give)\n',
    replace: 'tokens = tokens + give\n',
    tests: ['packages/rate-limiter/test/redis-limiter.test.ts'],
    redis: true,
  },
  {
    id: 'lease-not-wired-in-gateway',
    guards: 'ADR-0053: routes that opt in really use leases',
    file: 'apps/gateway/src/app.ts',
    find: '    primary: leasing ?? shared,',
    replace: '    primary: shared,',
    tests: ['apps/gateway/test/lease.test.ts'],
    redis: true,
  },
  {
    id: 'lease-not-returned-on-shutdown',
    guards: 'ADR-0053: held tokens are handed back when the instance stops',
    file: 'apps/gateway/src/app.ts',
    find: '      await redisParts.leasing?.close();',
    replace: '      await Promise.resolve();',
    tests: ['apps/gateway/test/lease.test.ts'],
    redis: true,
  },
  {
    id: 'trace-upstream-gets-inbound-span',
    guards: 'ADR-0054: the upstream receives the attempt span, not the client’s traceparent',
    file: 'apps/gateway/src/proxy/proxy-service.ts',
    find: "out['traceparent'] = formatTraceparent(span.context);",
    replace: "out['traceparent'] = headers['traceparent'] ?? formatTraceparent(span.context);",
    tests: ['apps/gateway/test/tracing.test.ts'],
  },
  {
    id: 'trace-invalid-traceparent-accepted',
    guards: 'ADR-0054: all-zero ids in an inbound traceparent are ignored',
    file: 'apps/gateway/src/tracing/trace-context.ts',
    find: 'if (ALL_ZERO.test(traceId) || ALL_ZERO.test(spanId)) return undefined;',
    replace: '',
    tests: ['apps/gateway/src/tracing/trace-context.test.ts'],
  },
  {
    id: 'trace-attributes-unrestricted',
    guards: 'ADR-0054: only allow-listed attributes reach a trace (no URLs or keys)',
    file: 'apps/gateway/src/tracing/tracer.ts',
    find: '!ALLOWED_ATTRIBUTES.has(key)) return;',
    replace: 'false) return;',
    tests: ['apps/gateway/src/tracing/tracer.test.ts'],
  },
  {
    id: 'trace-enabled-without-opt-in',
    guards: 'ADR-0054: tracing is off unless configured',
    file: 'apps/gateway/src/app.ts',
    find: 'config.tracing.enabled || traceEndpoint',
    replace: 'true || traceEndpoint',
    tests: ['apps/gateway/test/tracing.test.ts'],
  },
  {
    id: 'request-id-accepted-by-default',
    guards: 'ADR-0054: a client request ID is adopted only with server.acceptRequestId',
    file: 'apps/gateway/src/app.ts',
    find: "return accept && typeof header === 'string'",
    replace: "return typeof header === 'string'",
    tests: ['apps/gateway/test/tracing.test.ts'],
  },
  {
    id: 'trace-tracestate-unbounded',
    guards: 'ADR-0054: tracestate is bounded to 512 bytes',
    file: 'apps/gateway/src/tracing/trace-context.ts',
    find: '> MAX_TRACESTATE_BYTES',
    replace: '> 100000',
    tests: ['apps/gateway/src/tracing/trace-context.test.ts'],
  },
  {
    id: 'license-field-missing',
    guards: 'ADR-0060: every package declares the Apache-2.0 license',
    file: 'packages/shared/package.json',
    find: '  "license": "Apache-2.0",\n',
    replace: '',
    tests: ['scripts/license-check.test.ts'],
  },
  {
    id: 'sandbox-gen-duplicate-id',
    guards: 'M0-B: no id is shared between sandbox sets',
    file: 'scripts/gen-sandbox-config.ts',
    find: 'return `L${String(lane)}g${String(generation)}`;',
    replace: 'return `L${String(lane)}g1`;',
    tests: ['scripts/gen-sandbox-config.test.ts'],
  },
  {
    id: 'sandbox-gen-health-check',
    guards: 'M0-B: lane upstreams have no active health check',
    file: 'scripts/gen-sandbox-config.ts',
    find: "    '    loadBalancing: round-robin',",
    replace:
      "    '    loadBalancing: round-robin',\n    \"    healthCheck: { path: '/healthz' }\",",
    tests: ['scripts/gen-sandbox-config.test.ts'],
  },
  {
    id: 'gate-lease-without-predicate',
    guards: 'G3: a lease re-evaluates the clean predicate',
    file: 'packages/playground-core/src/pool.ts',
    find: 'if (cleanViolations(entry.set, read).length > 0) {',
    replace: 'if (cleanViolations(entry.set, read).length < 0) {',
    tests: ['packages/playground-core/test/gates.test.ts'],
  },
  {
    id: 'gate-single-verification-read',
    guards: 'G3: two agreeing reads are required',
    file: 'packages/playground-core/src/cleanup.ts',
    find: 'if (cleanViolations(set, first).length > 0 || cleanViolations(set, second).length > 0) {',
    replace: 'if (cleanViolations(set, first).length > 0) {',
    tests: ['packages/playground-core/test/gates.test.ts'],
  },
  {
    id: 'gate-scrub-while-open',
    guards: 'G8: nothing is sent to an open breaker early',
    file: 'packages/playground-core/src/cleanup.ts',
    find: 'if (remaining > 0) await ctx.clock.sleep(remaining);',
    replace: 'if (remaining < 0) await ctx.clock.sleep(remaining);',
    tests: ['packages/playground-core/test/gates.test.ts'],
  },
  {
    id: 'gate-baseline-ignored',
    guards: 'G7: session counters are deltas from the lease baseline',
    file: 'packages/playground-core/src/metrics.ts',
    find: 'const delta = sample.value - (before.get(keyOf(sample)) ?? 0);',
    replace: 'const delta = sample.value - 0 * (before.get(keyOf(sample)) ?? 0);',
    tests: ['packages/playground-core/test/gates.test.ts'],
  },
  {
    id: 'gate-foreign-label',
    guards: 'G4: a foreign route label is dropped',
    file: 'packages/playground-core/src/metrics.ts',
    find: 'if (route !== undefined && !set.routes.includes(route)) continue;',
    replace: 'if (route === "") continue;',
    tests: ['packages/playground-core/test/gates.test.ts'],
  },
  {
    id: 'gate-unscoped-family',
    guards: 'G4: a series without an id label is never session data',
    file: 'packages/playground-core/src/metrics.ts',
    find: 'if (route === undefined && upstream === undefined) continue;',
    replace: 'if (name === "") continue;',
    tests: ['packages/playground-core/test/gates.test.ts'],
  },
  {
    id: 'gate-retired-becomes-ready',
    guards: 'G3: a retired set is never leased',
    file: 'packages/playground-core/src/pool.ts',
    find: "entry.state = 'retired';",
    replace: "entry.state = 'ready';",
    tests: ['packages/playground-core/test/gates.test.ts'],
  },
  {
    id: 'gate-capacity-falls-back',
    guards: 'G9: a leased set is never handed out again',
    file: 'packages/playground-core/src/pool.ts',
    find: "if (entry?.state !== 'ready' || entry.token !== undefined) continue;",
    replace: 'if (entry === undefined) continue;',
    tests: ['packages/playground-core/test/gates.test.ts'],
  },
  {
    id: 'gate-lease-token-ignored',
    guards: 'G3: a stale session can do nothing',
    file: 'packages/playground-core/src/pool.ts',
    find: "holdsLease: () => entry.token === id && entry.state === 'leased',",
    replace: 'holdsLease: () => true,',
    tests: ['packages/playground-core/test/gates.test.ts'],
  },
  {
    id: 'gate-open-catalogue',
    guards: 'G6: only catalogue input reaches the gateway',
    file: 'packages/playground-core/src/catalogue.ts',
    find: "z.strictObject({ scenario: z.literal('cache') }),",
    replace: "z.object({ scenario: z.literal('cache') }),",
    tests: ['packages/playground-core/test/gates.test.ts'],
  },
  {
    id: 'gate-no-upstream-guard',
    guards: 'G9: repeated upstream failure stops leasing',
    file: 'packages/playground-core/src/pool.ts',
    find: 'if (upstream.length >= GUARD_RETIREMENTS) {',
    replace: 'if (upstream.length >= GUARD_RETIREMENTS * 100) {',
    tests: ['packages/playground-core/test/gates.test.ts'],
  },
  {
    id: 'gate-secret-header',
    guards: 'G5: only allowlisted response data is handed out',
    file: 'packages/playground-core/src/sandbox.ts',
    find: "errorCode: typeof body?.error?.code === 'string' ? body.error.code : null,",
    replace: 'errorCode: JSON.stringify(this.#options),',
    tests: ['packages/playground-core/test/gates.test.ts'],
  },
  {
    id: 'demo-address-quota',
    guards: 'ADR-0059: sessions per address are capped',
    file: 'apps/playground-api/src/app.ts',
    find: 'if (!perAddress.take(hasher.hash(request.ip))) {',
    replace: 'if (!perAddress.take(hasher.hash(request.ip), 0)) {',
    tests: ['apps/playground-api/test/api.test.ts'],
  },
  {
    id: 'demo-session-quota',
    guards: 'ADR-0059: gateway requests per session are capped',
    file: 'apps/playground-api/src/app.ts',
    find: 'if (!perSession.take(live.session.id, cost))',
    replace: 'if (!perSession.take(live.session.id, 0))',
    tests: ['apps/playground-api/test/api.test.ts'],
  },
  {
    id: 'demo-cookie-not-strict',
    guards: 'ADR-0059: the session cookie is SameSite=Strict and HttpOnly',
    file: 'apps/playground-api/src/app.ts',
    find: 'HttpOnly; SameSite=Strict;',
    replace: 'SameSite=Lax;',
    tests: ['apps/playground-api/test/api.test.ts'],
  },
  {
    id: 'demo-no-expiry',
    guards: 'ADR-0059: idle sessions expire',
    file: 'apps/playground-api/src/app.ts',
    find: 'clock.now() - live.createdAt >= LIFETIME_MS || clock.now() - live.usedAt >= IDLE_MS;',
    replace: 'clock.now() - live.createdAt >= LIFETIME_MS;',
    tests: ['apps/playground-api/test/api.test.ts'],
  },
  {
    id: 'demo-kill-switch',
    guards: 'ADR-0059: the kill switch refuses new sessions',
    file: 'apps/playground-api/src/app.ts',
    find: "if (options.disabled?.() === true) return fail(reply, 503, 'DEMO_UNAVAILABLE', 300);\n    sweep();",
    replace: 'sweep();',
    tests: ['apps/playground-api/test/api.test.ts'],
  },
  {
    id: 'admin-keys-leak-digest',
    guards: 'ADR-0065: the Keys view never carries a digest',
    file: 'apps/gateway/src/admin/admin-server.ts',
    find: 'expiresAt: key.expiresAtMs === undefined ? null : new Date(key.expiresAtMs).toISOString(),',
    replace:
      'expiresAt: key.expiresAtMs === undefined ? key.sha256 : new Date(key.expiresAtMs).toISOString(),',
    tests: ['apps/gateway/test/admin-views.test.ts'],
  },
  {
    id: 'openapi-drift-ignored',
    guards: 'ADR-0066: a contract change without regenerating the document fails',
    file: 'scripts/gen-openapi.ts',
    find: "title: 'PulseGate admin API (read-only)',",
    replace: "title: 'PulseGate admin API',",
    tests: ['scripts/gen-openapi.test.ts'],
  },
  {
    id: 'cli-init-overwrites',
    guards: 'ADR-0067: init never overwrites a file',
    file: 'packages/cli/src/run.ts',
    find: "await writeFile(join(dir, 'routes.yaml'), routes, { flag: 'wx' });",
    replace: "await writeFile(join(dir, 'routes.yaml'), routes);\n      return 0;",
    tests: ['packages/cli/test/cli.test.ts'],
  },
  {
    id: 'mcp-open-arguments',
    guards: 'ADR-0067: tool arguments are validated strictly',
    file: 'packages/mcp/src/server.ts',
    find: "if (!args.success) return fail('invalid arguments');",
    replace: 'if (!args.success) return { content: [] };',
    tests: ['packages/mcp/test/server.test.ts'],
  },
  {
    id: 'setup-key-in-file',
    guards: 'ADR-0068: the generated clients file holds the digest, never the key',
    file: 'apps/site/src/setup/model.ts',
    find: 'const apiKeySha256 = [...new Uint8Array(digest)]',
    replace: 'const apiKeySha256 = apiKey || [...new Uint8Array(digest)]',
    tests: ['apps/site/src/setup/model.test.ts'],
  },
  {
    id: 'setup-admin-exposed',
    guards: 'ADR-0068: the setup guide publishes the admin port on loopback only',
    file: 'apps/site/src/setup/model.ts',
    find: "'-p 127.0.0.1:9090:9090'",
    replace: "'-p 9090:9090'",
    tests: ['apps/site/src/setup/model.test.ts'],
  },
  {
    id: 'docs-invalid-yaml',
    guards: 'ADR-0068: documented configuration passes the real schema',
    file: 'apps/site/src/snippets.ts',
    find: 'redisFailurePolicy: closed #',
    replace: 'redisFailure: closed #',
    tests: ['apps/site/src/site.test.ts'],
  },
  {
    id: 'admin-buckets-ignored',
    guards: 'ADR-0058: buckets= trims the series',
    file: 'packages/observability/src/stats-window.ts',
    find: 'return count <= 0 ? [] : starts.slice(-count);',
    replace: 'return count < -1 ? [] : starts;',
    tests: ['apps/gateway/test/admin-filters.test.ts'],
  },
  {
    id: 'admin-filter-ignored',
    guards: 'ADR-0058: stats?routes= narrows the response',
    file: 'apps/gateway/src/admin/admin-server.ts',
    find: '        .filter((route) => only === undefined || only.has(route.id))',
    replace:
      '        .filter((route) => only === undefined || route.id.length > 0 || only.has(route.id))',
    tests: ['apps/gateway/test/admin-filters.test.ts'],
  },
  {
    id: 'admin-filter-unknown-id-accepted',
    guards: 'ADR-0058: an id that is not configured is a 400',
    file: 'apps/gateway/src/admin/id-filter.ts',
    find: 'if (ids.some((id) => !known.has(id))) throw bad(`"${param}" contains an unknown ${kind} id`);',
    replace: 'if (kind === \'\') throw bad(`"${param}" contains an unknown ${kind} id`);',
    tests: ['apps/gateway/test/admin-filters.test.ts'],
  },
  {
    id: 'admin-filter-limit-not-enforced',
    guards: 'ADR-0058: at most 16 ids per filtered request',
    file: 'apps/gateway/src/admin/id-filter.ts',
    find: 'if (ids.length > MAX_FILTER_IDS) {',
    replace: 'if (ids.length > MAX_FILTER_IDS * 100) {',
    tests: ['apps/gateway/test/admin-filters.test.ts'],
  },
  {
    id: 'admin-filter-duplicates-accepted',
    guards: 'ADR-0058: duplicate ids are a 400',
    file: 'apps/gateway/src/admin/id-filter.ts',
    find: 'if (requested.size !== ids.length) throw bad(',
    replace: 'if (requested.size < 0) throw bad(',
    tests: ['apps/gateway/test/admin-filters.test.ts'],
  },
  {
    id: 'admin-filter-empty-falls-back',
    guards: 'ADR-0058: an empty filter is a 400, never the unfiltered body',
    file: 'apps/gateway/src/admin/id-filter.ts',
    find: '  if (value === \'\') throw bad(`"${param}" must not be empty`);',
    replace: "  if (value === '') return undefined;",
    tests: ['apps/gateway/test/admin-filters.test.ts'],
  },
  {
    id: 'ready-despite-redis-down',
    guards: 'ADR-0034: fail-closed readiness reflects Redis',
    file: 'apps/gateway/src/app.ts',
    find: "? { ready: false, body: { status: 'not_ready', redis: 'unavailable' } }",
    replace: "? { ready: true, body: { status: 'not_ready', redis: 'unavailable' } }",
    tests: ['apps/gateway/test/redis.test.ts'],
    redis: true,
  },
];

function runTests(tests: string[], redis: boolean): boolean {
  const result = spawnSync('pnpm', ['exec', 'vitest', 'run', ...tests], {
    stdio: 'pipe',
    encoding: 'utf8',
    env: { ...process.env, ...(redis ? { REQUIRE_REDIS_TESTS: '1' } : {}) },
  });
  return result.status === 0;
}

const filter = process.argv[2];
const selected = MUTATIONS.filter(
  (mutation) => filter === undefined || mutation.id.includes(filter),
);
const baselines = new Map<string, boolean>();
const problems: string[] = [];
const originals = new Map<string, string>();

function restoreAll(): void {
  for (const [file, content] of originals) writeFileSync(file, content);
}
process.on('SIGINT', () => {
  restoreAll();
  process.exit(130);
});

for (const mutation of selected) {
  const label = mutation.id.padEnd(34);
  const baselineKey = `${String(mutation.redis === true)}:${mutation.tests.join(' ')}`;
  if (!baselines.has(baselineKey))
    baselines.set(baselineKey, runTests(mutation.tests, mutation.redis === true));
  if (baselines.get(baselineKey) !== true) {
    problems.push(
      `${mutation.id}: baseline tests fail unmutated (fix the suite, or start Docker for Redis)`,
    );
    console.log(`${label} BASELINE RED`);
    continue;
  }

  const original = readFileSync(mutation.file, 'utf8');
  const occurrences = original.split(mutation.find).length - 1;
  if (occurrences !== 1) {
    problems.push(
      `${mutation.id}: pattern found ${String(occurrences)}× in ${mutation.file} (update the mutation)`,
    );
    console.log(`${label} PATTERN ${occurrences === 0 ? 'MISSING' : 'AMBIGUOUS'}`);
    continue;
  }
  originals.set(mutation.file, original);
  try {
    writeFileSync(mutation.file, original.replace(mutation.find, mutation.replace));
    const survived = runTests(mutation.tests, mutation.redis === true);
    console.log(`${label} ${survived ? 'SURVIVED' : 'killed'}  (${mutation.guards})`);
    if (survived) problems.push(`${mutation.id} survived: ${mutation.guards}`);
  } finally {
    writeFileSync(mutation.file, original);
    originals.delete(mutation.file);
  }
}

if (problems.length > 0) {
  console.error(`\n${String(problems.length)} problem(s):\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}
console.log(`\nAll ${String(selected.length)} mutations killed.`);
