import type {
  CacheResponse,
  ClientsResponse,
  ConfigResponse,
  RateLimitsResponse,
  RoutesResponse,
  StatsResponse,
  SystemResponse,
  UpstreamsResponse,
} from '@pulsegate/admin-contract';
import type { MemoryCacheStats } from '@pulsegate/cache';
import type { ClientsConfig, GatewayConfig, RouteConfig } from '@pulsegate/config';
import type { StatsWindow } from '@pulsegate/observability';
import type { CircuitBreakerRegistry } from '@pulsegate/reliability';
import { GatewayError } from '@pulsegate/shared';
import { createReadStream } from 'node:fs';
import { createRequire } from 'node:module';
import fastify, { type FastifyReply, type FastifyServerOptions } from 'fastify';
import type { AdminTokenVerifier } from './admin-token.ts';
import type { UpstreamRegistry } from '../proxy/upstream-registry.ts';
import { parseBucketLimit, parseIdFilter } from './id-filter.ts';
import { UI_PREFIX, UI_SECURITY_HEADERS, type StaticUi } from './static-ui.ts';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Served without the admin token: dashboard static files only (ADR-0037, plan §5). */
    public?: boolean;
  }
}

export interface RateLimitBackend {
  kind: 'local' | 'redis';
  healthy: boolean;
  /** host:port only (ADR-0034). */
  target: string | null;
  degraded: boolean;
}

export interface AdminServerDeps {
  config: GatewayConfig;
  stats: StatsWindow;
  breakers: CircuitBreakerRegistry;
  upstreams: UpstreamRegistry;
  cacheStats: () => MemoryCacheStats;
  rateLimitBackend: () => RateLimitBackend;
  verifier: AdminTokenVerifier;
  fastifyOptions: FastifyServerOptions;
  /** Loaded clients file, if any; only ids, expiry and the disabled flag leave this module. */
  clients?: ClientsConfig | undefined;
  ready: () => boolean;
  tracingEnabled: boolean;
  /** Dashboard build to serve under /admin/ui/; without it those paths are 404. */
  ui?: StaticUi;
}

export interface AdminRoute {
  method: string;
  url: string;
  /** True for the static UI routes, the only ones exempt from the token check. */
  public: boolean;
}

function sendError(reply: FastifyReply, error: GatewayError, requestId: string): FastifyReply {
  return reply
    .code(error.status)
    .header('content-type', 'application/json; charset=utf-8')
    .header('x-request-id', requestId)
    .send(error.toBody(requestId));
}

const { version } = createRequire(import.meta.url)('../../package.json') as { version: string };

/** One route's configuration, field by field: no clients, keys or credentials (plan §5.1). */
function routeView(route: RouteConfig): RoutesResponse['routes'][number] {
  return {
    id: route.id,
    pathPrefix: route.pathPrefix,
    methods: [...route.methods],
    upstreamId: route.upstreamId,
    stripPrefix: route.stripPrefix,
    authRequired: route.auth.required,
    rateLimit: {
      capacity: route.rateLimit.capacity,
      refillRatePerSecond: route.rateLimit.refillRatePerSecond,
    },
    timeoutMs: route.timeoutMs,
    attemptTimeoutMs: route.attemptTimeoutMs ?? null,
    retries: {
      maxAttempts: route.retries.maxAttempts,
      baseDelayMs: route.retries.baseDelayMs,
      maxDelayMs: route.retries.maxDelayMs,
      retryableStatuses: [...route.retries.retryableStatuses],
    },
    cache: route.cache.enabled
      ? {
          enabled: true,
          ttlSeconds: route.cache.ttlSeconds,
          scope: route.cache.scope,
          varyHeaders: [...route.cache.varyHeaders],
          maxResponseBytes: route.cache.maxResponseBytes,
        }
      : {
          enabled: false,
          ttlSeconds: null,
          scope: null,
          varyHeaders: [],
          maxResponseBytes: null,
        },
    forwarding: {
      authorization: route.forwarding.authorization,
      forwardedHost: route.forwarding.forwardedHost,
    },
  };
}

/**
 * Admin listener (ADR-0020, plan §5): read-only JSON under /admin/api/*, shaped by the shared contracts in
 * `@pulsegate/admin-contract`, and the dashboard's static files under /admin/ui/. One Bearer-token hook,
 * registered before any route, guards every request the listener receives, including unknown paths. The
 * only exemption is a route registered with `config.public`, decided by the route the router actually
 * matched, never by inspecting the URL; `routes` lists what was registered for the bypass test.
 */
export function buildAdminServer(deps: AdminServerDeps) {
  const { config, stats, breakers, upstreams, verifier } = deps;
  const app = fastify(deps.fastifyOptions);
  const routes: AdminRoute[] = [];
  const authFailures = new WeakSet<object>();

  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) {
      routes.push({ method, url: route.url, public: route.config?.public === true });
    }
  });

  app.addHook('onRequest', (request, reply, done) => {
    if (request.routeOptions.config.public === true) {
      done();
      return;
    }
    if (verifier.verify(request.headers.authorization)) {
      done();
      return;
    }
    authFailures.add(request);
    void reply.header('www-authenticate', 'Bearer');
    void sendError(reply, new GatewayError('ADMIN_AUTHENTICATION_FAILED'), request.id);
  });

  app.addHook('onSend', (request, reply, payload, done) => {
    if (request.routeOptions.config.public === true) {
      // UI files set their own cache policy; UI errors are never cached.
      void reply.headers(UI_SECURITY_HEADERS);
      if (!reply.hasHeader('cache-control')) void reply.header('cache-control', 'no-store');
    } else {
      // API: JSON only, never cached by browsers or proxies, never sniffed or framed (plan §5).
      void reply.headers({
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
      });
    }
    done(null, payload);
  });

  app.addHook('onResponse', (request, reply, done) => {
    const queryStart = (request.raw.url ?? '').indexOf('?');
    request.log.info(
      {
        method: request.raw.method,
        path: queryStart === -1 ? request.raw.url : request.raw.url?.slice(0, queryStart),
        statusCode: reply.statusCode,
        durationMs: Math.round(reply.elapsedTime * 100) / 100,
        errorCode: authFailures.has(request) ? 'ADMIN_AUTHENTICATION_FAILED' : undefined,
      },
      'admin request completed',
    );
    done();
  });

  app.setNotFoundHandler((request, reply) =>
    sendError(reply, new GatewayError('ROUTE_NOT_FOUND'), request.id),
  );
  app.setErrorHandler((error, request, reply) => {
    // Typed client errors (a bad filter, ADR-0058) keep their status and normalized body; anything else is a 500.
    if (error instanceof GatewayError) return sendError(reply, error, request.id);
    request.log.warn({ err: error }, 'admin request failed');
    return sendError(reply, new GatewayError('INTERNAL_ERROR', { cause: error }), request.id);
  });

  // Dashboard static files, without a token (ADR-0037): GET and HEAD only.
  app.get('/admin/ui', { config: { public: true } }, (_request, reply) =>
    reply.code(308).header('location', UI_PREFIX).send(),
  );
  app.get(`${UI_PREFIX}*`, { config: { public: true } }, async (request, reply) => {
    const { ui } = deps;
    try {
      if (ui === undefined) throw new GatewayError('ROUTE_NOT_FOUND');
      const file = await ui.resolve(request.raw.url ?? '');
      void reply
        .header('content-type', file.contentType)
        .header('content-length', String(file.size))
        .header('cache-control', file.cacheControl);
      // HEAD: Fastify's generated HEAD route discards the stream and keeps content-length.
      return await reply.send(createReadStream(file.path));
    } catch (error) {
      if (!(error instanceof GatewayError)) throw error;
      return sendError(reply, error, request.id);
    }
  });

  const series = (id: string, buckets?: number) => {
    const result = stats.routeSeries(id, buckets);
    // Every configured route has a series; a missing one is a wiring bug, not a client error.
    if (result === undefined) throw new Error(`no stats series for route ${id}`);
    return result;
  };

  // `?routes=a,b` narrows `routes[]` (ADR-0058). `total` stays the gateway-wide series: it is NOT the sum of the
  // filtered routes, so a consumer that needs per-route isolation must ignore it.
  app.get('/admin/api/stats', (request): StatsResponse => {
    const only = parseIdFilter(
      request.raw.url ?? '',
      'routes',
      config.routes.map((route) => route.id),
      'route',
    );
    const buckets = parseBucketLimit(request.raw.url ?? '');
    return {
      ...stats.envelope(),
      total: stats.totalSeries(buckets),
      routes: config.routes
        .filter((route) => only === undefined || only.has(route.id))
        .map((route) => ({ id: route.id, series: series(route.id, buckets) })),
    };
  });

  // `?ids=a,b` narrows `upstreams[]` (ADR-0058).
  app.get('/admin/api/upstreams', (request): UpstreamsResponse => {
    const only = parseIdFilter(
      request.raw.url ?? '',
      'ids',
      config.upstreams.map((upstream) => upstream.id),
      'upstream',
    );
    const buckets = parseBucketLimit(request.raw.url ?? '');
    const snapshots = breakers.snapshot();
    return {
      ...stats.envelope(),
      upstreams: config.upstreams
        .filter((upstream) => only === undefined || only.has(upstream.id))
        .map((upstream) => {
          const upstreamSeries = stats.upstreamSeries(upstream.id, buckets);
          const snapshot = snapshots[upstream.id];
          if (upstreamSeries === undefined || snapshot === undefined) {
            throw new Error(`no stats or breaker for upstream ${upstream.id}`);
          }
          return {
            id: upstream.id,
            loadBalancing: upstream.loadBalancing,
            activeHealthCheck: upstream.healthCheck !== undefined,
            // Validated config: http(s), no credentials, query or fragment (ADR-0013, ADR-0019, ADR-0051).
            targets: upstreams.targetStates(upstream.id),
            breaker: {
              state: snapshot.state,
              consecutiveFailures: snapshot.consecutiveFailures,
              halfOpenInFlight: snapshot.halfOpenInFlight,
              settings: {
                failureThreshold: upstream.circuitBreaker.failureThreshold,
                openDurationMs: upstream.circuitBreaker.openDurationMs,
                halfOpenMaxRequests: upstream.circuitBreaker.halfOpenMaxRequests,
                halfOpenSuccessThreshold: upstream.circuitBreaker.halfOpenSuccessThreshold,
                failureStatuses: [...upstream.circuitBreaker.failureStatuses],
              },
            },
            series: upstreamSeries,
          };
        }),
    };
  });

  // Configuration only: no clients, keys or credentials (plan §5.1).
  app.get('/admin/api/routes', (): RoutesResponse => ({
    ...stats.envelope(),
    routes: config.routes.map(routeView),
  }));

  app.get('/admin/api/rate-limits', (): RateLimitsResponse => ({
    ...stats.envelope(),
    mode: config.rateLimit.mode,
    redisFailurePolicy:
      config.rateLimit.mode === 'redis' ? config.rateLimit.redisFailurePolicy : null,
    backend: deps.rateLimitBackend(),
    maxBuckets: config.rateLimit.maxBuckets,
    routes: config.routes.map((route) => ({
      id: route.id,
      policy: {
        capacity: route.rateLimit.capacity,
        refillRatePerSecond: route.rateLimit.refillRatePerSecond,
      },
      series: series(route.id),
    })),
  }));

  app.get('/admin/api/cache', (): CacheResponse => {
    const usage = deps.cacheStats();
    return {
      ...stats.envelope(),
      limits: {
        maxEntries: config.responseCache.maxEntries,
        maxBytes: config.responseCache.maxBytes,
      },
      usage: { entries: usage.entries, bytes: usage.bytes },
      evictions: {
        lifetime: { capacity: usage.evictedCapacity, expired: usage.evictedExpired },
      },
      routes: config.routes.flatMap((route) =>
        route.cache.enabled
          ? [
              {
                id: route.id,
                scope: route.cache.scope,
                ttlSeconds: route.cache.ttlSeconds,
                series: series(route.id),
              },
            ]
          : [],
      ),
    };
  });

  // Allowlisted read-only views (ADR-0065): built field by field, never by serialising an internal object.
  app.get('/admin/api/system', (): SystemResponse => {
    const envelope = stats.envelope();
    const backend = deps.rateLimitBackend();
    const listener = ({ host, port }: { host: string; port: number }) => ({ host, port });
    return {
      ...envelope,
      version,
      nodeVersion: process.versions.node,
      ready: deps.ready(),
      uptimeSeconds: Math.max(
        0,
        Math.floor((envelope.generatedAt - envelope.instance.startedAt) / 1000),
      ),
      listeners: {
        public: listener(config.server),
        admin: listener(config.admin),
        operations: listener(config.operations),
      },
      limits: {
        maxRequestBodyBytes: config.server.limits.maxRequestBodyBytes,
        maxResponseBodyBytes: config.server.limits.maxResponseBodyBytes,
      },
      shutdownTimeoutMs: config.server.shutdownTimeoutMs,
      rateLimit: {
        mode: config.rateLimit.mode,
        healthy: backend.healthy,
        degraded: backend.degraded,
        target: backend.target,
      },
      tracingEnabled: deps.tracingEnabled,
      counts: {
        routes: config.routes.length,
        upstreams: config.upstreams.length,
        clients: deps.clients?.clients.length ?? 0,
      },
    };
  });

  app.get('/admin/api/clients', (): ClientsResponse => ({
    ...stats.envelope(),
    clients: (deps.clients?.clients ?? []).map((client) => ({
      id: client.id,
      enabled: client.enabled,
      keys: client.keys.map((key) => ({
        id: key.id,
        expiresAt: key.expiresAtMs === undefined ? null : new Date(key.expiresAtMs).toISOString(),
      })),
    })),
  }));

  app.get('/admin/api/config', (): ConfigResponse => ({
    ...stats.envelope(),
    server: {
      acceptRequestId: config.server.acceptRequestId,
      trustedProxies: [...config.server.trustedProxies],
    },
    rateLimit: {
      mode: config.rateLimit.mode,
      redisFailurePolicy:
        config.rateLimit.mode === 'redis' ? config.rateLimit.redisFailurePolicy : null,
      maxBuckets: config.rateLimit.maxBuckets,
      commandTimeoutMs: config.rateLimit.redis.commandTimeoutMs,
    },
    responseCache: {
      maxEntries: config.responseCache.maxEntries,
      maxBytes: config.responseCache.maxBytes,
    },
    // The collector endpoint is deliberately absent: a URL can carry credentials.
    tracing: { enabled: deps.tracingEnabled, sampleRatio: config.tracing.sampleRatio },
    upstreams: config.upstreams.map((upstream) => ({
      id: upstream.id,
      targets: upstream.targets.map((target) => target.baseUrl),
      loadBalancing: upstream.loadBalancing,
      outlierEjection: {
        consecutiveFailures: upstream.outlierEjection.consecutiveFailures,
        ejectionMs: upstream.outlierEjection.ejectionMs,
        maxEjectedPercent: upstream.outlierEjection.maxEjectedPercent,
      },
      healthCheck:
        upstream.healthCheck === undefined
          ? null
          : {
              path: upstream.healthCheck.path,
              intervalMs: upstream.healthCheck.intervalMs,
              timeoutMs: upstream.healthCheck.timeoutMs,
              unhealthyThreshold: upstream.healthCheck.unhealthyThreshold,
              healthyThreshold: upstream.healthCheck.healthyThreshold,
            },
      circuitBreaker: {
        failureThreshold: upstream.circuitBreaker.failureThreshold,
        openDurationMs: upstream.circuitBreaker.openDurationMs,
        halfOpenMaxRequests: upstream.circuitBreaker.halfOpenMaxRequests,
        halfOpenSuccessThreshold: upstream.circuitBreaker.halfOpenSuccessThreshold,
        failureStatuses: [...upstream.circuitBreaker.failureStatuses],
      },
    })),
    routes: config.routes.map(routeView),
  }));

  return { app, routes };
}
