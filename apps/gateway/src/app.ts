import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  assertClientsForAuth,
  ConfigError,
  type ClientsConfig,
  type GatewayConfig,
} from '@pulsegate/config';
import {
  LeasingLimiter,
  LocalTokenBucketLimiter,
  RateLimiterUnavailableError,
  RedisTokenBucketLimiter,
  ResilientRateLimiter,
  type LeaseEvent,
  type RateLimiter,
} from '@pulsegate/rate-limiter';
import { Redis } from 'ioredis';
import {
  cacheableHeaders,
  cacheKey,
  cachePartition,
  InflightFills,
  MemoryResponseCache,
  type CachedResponse,
  type FillOutcome,
  requestBypassReason,
  storability,
} from '@pulsegate/cache';
import { GatewayMetrics, StatsWindow } from '@pulsegate/observability';
import { CircuitBreakerRegistry } from '@pulsegate/reliability';
import { GatewayError, isGatewayError } from '@pulsegate/shared';
import fastify, {
  LogController,
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import { buildAdminServer, type AdminRoute, type RateLimitBackend } from './admin/admin-server.ts';
import { AdminTokenVerifier } from './admin/admin-token.ts';
import { StaticUi } from './admin/static-ui.ts';
import {
  ApiKeyAuthenticator,
  AuthenticationError,
  type ClientIdentity,
} from './auth/authenticator.ts';
import { resolveClientAddress, TrustedProxies } from './proxy/client-address.ts';
import {
  CircuitOpenError,
  ClientAbortedError,
  ProxyService,
  type BodyCapture,
} from './proxy/proxy-service.ts';
import { UpstreamRegistry } from './proxy/upstream-registry.ts';
import { parseRedisUrl } from './redis/redis-url.ts';
import { singleFlight } from './redis/single-flight.ts';
import { parseRequestTarget } from './routing/request-target.ts';
import {
  formatTraceparent,
  OtlpHttpExporter,
  parseTraceparent,
  sanitizeTracestate,
  Tracer,
  type Span,
  type SpanExporter,
} from './tracing/index.ts';
import { MethodNotAllowedError, RouteRegistry } from './routing/route-registry.ts';

export interface GatewayOptions {
  /** OTLP/HTTP base URL from OTEL_EXPORTER_OTLP_ENDPOINT; setting it enables tracing (ADR-0054). */
  otlpEndpoint?: string;
  /** Span exporter override (tests); setting it enables tracing. */
  spanExporter?: SpanExporter;
  /** Fastify logger setting; defaults to pino at LOG_LEVEL (or "info"). */
  logger?: FastifyServerOptions['logger'];
  /** Validated clients file; required when any route has auth.required (ADR-0031). */
  clients?: ClientsConfig;
  /** Rate limiter override, e.g. a limiter with a fake clock in tests (default: local, ADR-0032). */
  limiter?: RateLimiter;
  /** Local-limiter sweep interval (default 60 s); shorter in tests. */
  sweepIntervalMs?: number;
  /** Backoff jitter source (default Math.random); deterministic in tests (ADR-0033). */
  random?: () => number;
  /** Clock for circuit breakers (default performance.now); fake in tests. */
  breakerClock?: () => number;
  /** Redis connection URL, from the REDIS_URL env var; required when rateLimit.mode is "redis" (ADR-0034). */
  redisUrl?: string;
  /** Wall clock for cache TTLs (default Date.now); fake in tests (ADR-0036). */
  cacheClock?: () => number;
  /** Include Node process metrics in /metrics (default true). */
  processMetrics?: boolean;
  /**
   * Admin bearer token, from the ADMIN_TOKEN env var (ADR-0020). Unset or empty: no admin listener and no
   * stats window. Shorter than 32 characters: startup fails.
   */
  adminToken?: string;
  /**
   * Dashboard build directory served at /admin/ui/ (ADR-0037), from PULSEGATE_ADMIN_UI_DIR. Only with the admin
   * listener; a directory without index.html fails startup.
   */
  adminUiDir?: string;
  /** Clocks and reservoir randomness for the admin stats window; fake in tests (ADR-0038). */
  statsClocks?: { wallClock?: () => number; monotonic?: () => number; random?: () => number };
}

export interface Gateway {
  /** Public data-plane listener: proxied traffic only (ADR-0022). */
  readonly public: FastifyInstance;
  /** Operations listener: /health and /ready (ADR-0022). */
  readonly operations: FastifyInstance;
  /** Prometheus metrics served on the operations listener's /metrics (ADR-0036). */
  readonly metrics: GatewayMetrics;
  /** Cache fills in flight and waiters on them, for gauges and tests (ADR-0050). */
  readonly coalescing: { stats(): { pendingKeys: number; waiters: number } };
  /** The tracer, present only when tracing is enabled (ADR-0054). */
  readonly tracer: Tracer | undefined;
  /** Admin listener (ADR-0020), only when an admin token is configured. */
  readonly admin: FastifyInstance | undefined;
  /** Every route registered on the admin listener, for the auth-bypass test (plan §5). */
  readonly adminRoutes: readonly AdminRoute[];
  /** Rolling 5-minute stats behind the admin API (ADR-0038), only with the admin listener. */
  readonly stats: StatsWindow | undefined;
  /** Listens on the configured hosts and ports. */
  start(): Promise<void>;
  /**
   * Graceful shutdown (ADR-0030): /ready turns 503, the public listener stops accepting, in-flight
   * requests drain for up to `server.shutdownTimeoutMs`, then remaining connections and upstream calls
   * are force-closed. Idempotent: repeated calls return the same promise.
   */
  /** Starts the active health checks (`start()` does this; idempotent, for tests that listen directly). */
  startHealthChecks(): void;
  close(): Promise<ShutdownResult>;
}

export interface ShutdownResult {
  /** True when the drain deadline expired and connections were force-closed. */
  forced: boolean;
}

/** Gateway request IDs are always generated, never taken from the client (ADR-0027). */
export function newRequestId(): string {
  return `req_${randomUUID()}`;
}

/** Outgoing headers as the cache rules expect them (numbers as strings). */
function normalizeHeaders(
  headers: Record<string, string | string[] | number | undefined>,
): Record<string, string | string[] | undefined> {
  const out: Record<string, string | string[] | undefined> = {};
  for (const [name, value] of Object.entries(headers)) {
    out[name] = typeof value === 'number' ? String(value) : value;
  }
  return out;
}

interface RequestOutcome {
  routeId?: string;
  clientId?: string;
  authFailure?: string;
  errorCode?: string;
  /** Upstream attempts made, including retries (ADR-0033). */
  attempts?: number;
  /** "degraded" when a fail-open local fallback decided (ADR-0034). */
  rateLimitMode?: string;
  /** hit | miss | bypass on cache-enabled routes (ADR-0036). */
  cacheStatus?: 'hit' | 'miss' | 'bypass' | 'coalesced';
  /** Request ID of the leader whose fetch this request waited for (ADR-0050). */
  coalescedWith?: string;
  /** What happened to a miss's response: stored | not_storable | too_large. */
  cacheStore?: 'stored' | 'not_storable' | 'too_large';
  /** The server span; present only when tracing is on (ADR-0054). */
  span?: Span;
  /** A client X-Request-ID that was not adopted as the request ID (bounded, printable ASCII). */
  clientRequestId?: string;
  /** Request metrics are recorded exactly once (completion or abort). */
  metricsRecorded?: boolean;
}

/** How often full buckets are swept from the local limiter (ADR-0032). */
const SWEEP_INTERVAL_MS = 60_000;
const LEASE_SWEEP_INTERVAL_MS = 1000;

function sendError(reply: FastifyReply, error: GatewayError, requestId: string): FastifyReply {
  if (error instanceof MethodNotAllowedError) void reply.header('allow', error.allow);
  if (error instanceof CircuitOpenError) {
    void reply.header('retry-after', String(error.retryAfterSeconds));
  }
  return reply
    .code(error.status)
    .header('content-type', 'application/json; charset=utf-8')
    .header('x-request-id', requestId)
    .send(error.toBody(requestId));
}

/** Writes a normalized 400 straight to a socket Node will not hand to Fastify (ADR-0023). */
function rejectSocket(
  socket: Duplex,
  message: string,
  log: FastifyBaseLogger,
  metrics: GatewayMetrics,
  stats: StatsWindow | undefined,
): void {
  // The peer may already be gone (e.g. a reset during parsing).
  if (!socket.writable) return;
  metrics.requestCompleted({
    routeId: undefined,
    statusCode: 400,
    code: 'BAD_REQUEST',
    durationSeconds: 0,
  });
  stats?.recordRequest({ routeId: undefined, statusCode: 400, code: 'BAD_REQUEST', latencyMs: 0 });
  const requestId = newRequestId();
  const body = JSON.stringify(
    new GatewayError('BAD_REQUEST', { publicMessage: message }).toBody(requestId),
  );
  socket.on('error', () => undefined);
  socket.end(
    [
      'HTTP/1.1 400 Bad Request',
      'Content-Type: application/json; charset=utf-8',
      `Content-Length: ${String(Buffer.byteLength(body))}`,
      `X-Request-ID: ${requestId}`,
      'Connection: close',
      '',
      body,
    ].join('\r\n'),
  );
  log.info(
    { requestId, statusCode: 400, errorCode: 'BAD_REQUEST', reason: message },
    'request rejected',
  );
}

const ACCEPTED_REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

/** The request ID: a client's X-Request-ID only when server.acceptRequestId is on and it matches the pattern (ADR-0054). */
export function requestIdFor(
  header: string | string[] | undefined,
  accept: boolean,
  generate: () => string = newRequestId,
): string {
  return accept && typeof header === 'string' && ACCEPTED_REQUEST_ID.test(header)
    ? header
    : generate();
}

function optionalTracestate(value: string | string[] | undefined): { tracestate?: string } {
  const tracestate = sanitizeTracestate(value);
  return tracestate === undefined ? {} : { tracestate };
}

function baseOptions(options: GatewayOptions, acceptRequestId = false): FastifyServerOptions {
  return {
    logger: options.logger ?? { level: process.env['LOG_LEVEL'] ?? 'info' },
    // The onResponse hook writes one redacted line per request instead of Fastify's default logs.
    logController: new LogController({
      disableRequestLogging: true,
      requestIdLogLabel: 'requestId',
    }),
    requestIdHeader: false,
    genReqId: (request) => requestIdFor(request.headers['x-request-id'], acceptRequestId),
    trustProxy: false,
    return503OnClosing: true,
  };
}

function buildPublicServer(
  config: GatewayConfig,
  options: GatewayOptions,
  upstreams: UpstreamRegistry,
  limiter: RateLimiter,
  breakers: CircuitBreakerRegistry,
  cache: MemoryResponseCache,
  fills: InflightFills,
  cacheNow: () => number,
  metrics: GatewayMetrics,
  stats: StatsWindow | undefined,
  tracer: Tracer | undefined,
) {
  const limiterMode = config.rateLimit.mode;
  const upstreamOf = new Map(config.routes.map((route) => [route.id, route.upstreamId]));
  const authenticator =
    options.clients === undefined ? undefined : new ApiKeyAuthenticator(options.clients);
  const routes = new RouteRegistry(config.routes);
  const trusted = new TrustedProxies(config.server.trustedProxies);
  const proxy = new ProxyService({
    limits: config.server.limits,
    breakers,
    ...(options.random === undefined ? {} : { random: options.random }),
    onAttemptSettled: (upstreamId, attemptOutcome, seconds, routeId, targetId) => {
      metrics.upstreamAttempt(upstreamId, attemptOutcome, seconds);
      metrics.upstreamTargetAttempt(upstreamId, targetId, attemptOutcome);
      stats?.recordAttempt({
        routeId,
        upstreamId,
        outcome: attemptOutcome,
        latencyMs: seconds * 1000,
      });
    },
  });
  const outcomes = new WeakMap<FastifyRequest, RequestOutcome>();

  const app = fastify({
    ...baseOptions(options, config.server.acceptRequestId),
    // Malformed HTTP that Node's parser rejects never reaches a route; answer in the normalized shape
    // (ADR-0011) instead of Fastify's default body.
    clientErrorHandler: (error, socket) => {
      rejectSocket(socket, 'Malformed HTTP request', app.log, metrics, stats);
      app.log.debug({ err: error }, 'HTTP parser rejected request');
    },
    frameworkErrors: (error, request, reply) => {
      outcomes.set(request, { errorCode: 'BAD_REQUEST' });
      request.log.debug({ err: error }, 'framework rejected request');
      void sendError(reply, new GatewayError('BAD_REQUEST'), request.id);
    },
  });

  // Bodies are streamed to the upstream untouched, never parsed by the gateway.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', (_request, _payload, done) => {
    done(null);
  });

  app.server.on('upgrade', (_request, socket: Duplex) => {
    rejectSocket(socket, 'Protocol upgrade not supported', app.log, metrics, stats);
  });
  app.server.on('connect', (_request, socket: Duplex) => {
    rejectSocket(socket, 'CONNECT not supported', app.log, metrics, stats);
  });

  const handle = async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> => {
    const outcome: RequestOutcome = {};
    outcomes.set(request, outcome);
    const clientRequestId = request.headers['x-request-id'];
    if (typeof clientRequestId === 'string' && clientRequestId !== request.id) {
      // Not adopted (acceptRequestId off, or not matching the pattern): logged, bounded, never trusted.
      outcome.clientRequestId = /^[\x20-\x7e]*$/.test(clientRequestId)
        ? clientRequestId.slice(0, 64)
        : '(non-printable)';
    }
    // Server span: a child of a valid inbound traceparent, else a new trace (ADR-0054).
    const span = tracer?.startSpan(
      'gateway.request',
      'server',
      parseTraceparent(request.headers['traceparent']),
    );
    if (span !== undefined) {
      outcome.span = span;
      void reply.header('traceparent', formatTraceparent(span.context));
    }
    const startedAtMs = performance.now();
    /** True once this request waited on another's fill: its deadline then counts from `startedAtMs` (ADR-0050). */
    let waitedOnFill = false;
    /** Set while this request leads a cache fill (ADR-0050); settled exactly once, on every path. */
    let settleFill: ((outcome: FillOutcome) => void) | undefined;
    const response: ServerResponse = reply.raw;
    const client = new AbortController();
    response.once('close', () => {
      if (!response.writableFinished) client.abort();
    });

    try {
      const target = parseRequestTarget(request.raw.url ?? '');
      const match = routes.match(request.raw.method ?? '', target.rawPath);
      outcome.routeId = match.route.id;

      let identity: ClientIdentity | undefined;
      if (match.route.auth.required) {
        // createGateway refuses to start without clients when a route needs auth.
        if (authenticator === undefined) throw new GatewayError('INTERNAL_ERROR');
        identity = authenticator.authenticate(request.headers['x-api-key']);
        outcome.clientId = identity.clientId;
      }

      const forwardedForHeader = request.headers['x-forwarded-for'];
      const address = resolveClientAddress(
        request.raw.socket.remoteAddress ?? '',
        Array.isArray(forwardedForHeader) ? forwardedForHeader.join(',') : forwardedForHeader,
        trusted,
      );

      // Per route and caller: client id when authenticated, otherwise the resolved client IP (ADR-0032).
      const subject =
        identity === undefined ? `ip:${address.clientIp}` : `client:${identity.clientId}`;
      let decision;
      const rlSpan =
        span === undefined
          ? undefined
          : tracer?.startSpan('gateway.rate_limit', 'internal', span.context);
      rlSpan?.setAttribute('pulsegate.route', match.route.id);
      try {
        decision = await limiter.consume(`${match.route.id}:${subject}`, match.route.rateLimit);
        rlSpan?.setAttribute('rate_limit.allowed', decision.allowed);
        rlSpan?.end('ok');
      } catch (error) {
        rlSpan?.end('error');
        if (!(error instanceof RateLimiterUnavailableError)) throw error;
        // Fail-closed: the shared limiter can't decide (ADR-0034).
        metrics.rateLimiterUnavailable(match.route.id);
        stats?.recordLimiterUnavailable(match.route.id);
        void reply.header('retry-after', '1');
        throw new GatewayError('RATE_LIMITER_UNAVAILABLE', { cause: error });
      }
      const rateHeaders: Record<string, string> = {
        'x-ratelimit-limit': String(decision.limit),
        'x-ratelimit-remaining': String(decision.remaining),
        'x-ratelimit-reset': String(Math.ceil(decision.resetAfterMs / 1000)),
      };
      if (decision.degraded === true) {
        // Fail-open fallback: per-instance budget while Redis is unavailable (ADR-0034).
        rateHeaders['x-ratelimit-mode'] = 'degraded';
        outcome.rateLimitMode = 'degraded';
      }
      metrics.rateLimitDecision(
        match.route.id,
        decision.allowed,
        decision.degraded === true ? 'degraded' : limiterMode,
      );
      stats?.recordRateLimit(match.route.id, decision.allowed, decision.degraded === true);
      void reply.headers(rateHeaders);
      if (!decision.allowed) {
        void reply.header(
          'retry-after',
          String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000))),
        );
        throw new GatewayError('RATE_LIMIT_EXCEEDED');
      }

      // Response cache, after auth and rate limiting, before the breaker (ADR-0010, ADR-0036).
      const routeCache = match.route.cache.enabled ? match.route.cache : undefined;
      let capture: BodyCapture | undefined;
      const cacheSpan =
        routeCache === undefined || span === undefined
          ? undefined
          : tracer?.startSpan('gateway.cache', 'internal', span.context);
      const setCache = (result: 'hit' | 'miss' | 'bypass' | 'coalesced'): void => {
        outcome.cacheStatus = result;
        cacheSpan?.setAttribute('cache.result', result);
        cacheSpan?.end('ok');
      };
      if (routeCache !== undefined) {
        const method = request.raw.method ?? 'GET';
        const bypass = requestBypassReason(
          method,
          request.headers,
          match.route.forwarding.authorization,
        );
        if (bypass === undefined) {
          const key = cacheKey({
            routeId: match.route.id,
            method,
            rawPath: target.rawPath,
            rawQuery: target.rawQuery,
            partition: cachePartition(routeCache, identity?.clientId),
            varyHeaders: routeCache.varyHeaders,
            requestHeaders: request.headers,
          });
          const routeId = match.route.id;
          const serveCached = async (
            entry: CachedResponse,
            label: 'HIT' | 'COALESCED',
          ): Promise<FastifyReply> =>
            await reply
              .code(entry.statusCode)
              .headers(entry.headers)
              .headers(rateHeaders)
              .header('x-cache', label)
              .header(
                'age',
                String(Math.max(0, Math.floor((cacheNow() - entry.storedAtMs) / 1000))),
              )
              .header('x-request-id', request.id)
              .send(entry.body);
          // Single-flight (ADR-0050): a hit, or lead the fill, or wait for the leader's stored entry. A waiter whose
          // leader failed or aborted hands off by looping; every wait is bounded by this request's own deadline.
          for (;;) {
            const hit = await cache.get(key);
            if (hit !== undefined) {
              setCache('hit');
              metrics.cacheLookup(routeId, 'hit');
              stats?.recordCacheLookup(routeId, 'hit');
              return await serveCached(hit, 'HIT');
            }
            if (!routeCache.coalesce) break;
            const joined = fills.join(key, request.id);
            if (joined.role === 'leader') {
              settleFill = joined.settle;
              // Whatever happens to this request, the fill ends. Deferred one turn so a body that finished cleanly
              // settles as stored (the capture's complete) before this safety net runs.
              response.once('close', () => {
                setImmediate(() => {
                  joined.settle({
                    stored: false,
                    reason: client.signal.aborted ? 'aborted' : 'failed',
                  });
                });
              });
              break;
            }
            if (joined.role === 'none') {
              metrics.cacheCoalesceFallback(routeId, joined.reason);
              break;
            }
            waitedOnFill = true;
            const remainingMs = match.route.timeoutMs - (performance.now() - startedAtMs);
            if (remainingMs <= 0) {
              metrics.cacheCoalesceFallback(routeId, 'deadline');
              throw new GatewayError('UPSTREAM_TIMEOUT');
            }
            const result = await joined.wait(
              AbortSignal.any([client.signal, AbortSignal.timeout(Math.ceil(remainingMs))]),
            );
            if (result.stored) {
              setCache('coalesced');
              if (joined.leader !== undefined) outcome.coalescedWith = joined.leader;
              metrics.cacheLookup(routeId, 'coalesced');
              stats?.recordCacheLookup(routeId, 'coalesced');
              return await serveCached(result.entry, 'COALESCED');
            }
            if (result.reason === 'cancelled') {
              if (client.signal.aborted) throw new ClientAbortedError();
              metrics.cacheCoalesceFallback(routeId, 'deadline');
              throw new GatewayError('UPSTREAM_TIMEOUT');
            }
            if (result.reason === 'not_storable' || result.reason === 'too_large') {
              // Never shared: fetch for ourselves, exactly as without deduplication.
              metrics.cacheCoalesceFallback(routeId, result.reason);
              break;
            }
            metrics.cacheCoalesceFallback(routeId, 'handoff');
          }
          setCache('miss');
          metrics.cacheLookup(match.route.id, 'miss');
          stats?.recordCacheLookup(match.route.id, 'miss');
          capture = {
            begin: (statusCode, headers) => {
              // Freshness counts from when the response arrived, not when its body finished.
              const receivedAtMs = cacheNow();
              const verdict = storability(
                statusCode,
                normalizeHeaders(headers),
                routeCache,
                receivedAtMs,
              );
              if (!verdict.storable) {
                outcome.cacheStore = 'not_storable';
                metrics.cacheStore(routeId, 'not_storable');
                stats?.recordCacheStore(routeId, 'not_storable');
                // Never shared: waiters fetch for themselves (ADR-0050).
                settleFill?.({ stored: false, reason: 'not_storable' });
                return undefined;
              }
              return {
                maxBytes: routeCache.maxResponseBytes,
                complete: (body) => {
                  const storedAtMs = receivedAtMs;
                  outcome.cacheStore = 'stored';
                  metrics.cacheStore(routeId, 'stored');
                  stats?.recordCacheStore(routeId, 'stored');
                  const entry: CachedResponse = {
                    statusCode,
                    headers: cacheableHeaders(headers),
                    body,
                    storedAtMs,
                    expiresAtMs: storedAtMs + verdict.ttlMs,
                  };
                  void cache.set(key, entry);
                  // Waiters are served this very entry (ADR-0050).
                  settleFill?.({ stored: true, entry });
                },
                tooLarge: () => {
                  outcome.cacheStore = 'too_large';
                  metrics.cacheStore(routeId, 'too_large');
                  stats?.recordCacheStore(routeId, 'too_large');
                  settleFill?.({ stored: false, reason: 'too_large' });
                },
              };
            },
          };
        } else {
          setCache('bypass');
          metrics.cacheLookup(match.route.id, 'bypass');
          stats?.recordCacheLookup(match.route.id, 'bypass');
        }
        rateHeaders['x-cache'] = outcome.cacheStatus === 'miss' ? 'MISS' : 'BYPASS';
        void reply.header('x-cache', rateHeaders['x-cache']);
      }

      const result = await proxy.forward({
        request: request.raw,
        route: match.route,
        upstream: upstreams.getById(match.route.upstreamId),
        forwardedPath: match.forwardedPath,
        rawQuery: target.rawQuery,
        requestId: request.id,
        ...(tracer === undefined || span === undefined
          ? {}
          : {
              trace: {
                tracer,
                parent: span.context,
                ...optionalTracestate(request.headers['tracestate']),
              },
            }),
        forwardedFor: address.forwardedFor,
        viaTrustedProxy: address.viaTrustedProxy,
        clientSignal: client.signal,
        ...(waitedOnFill ? { startedAtMs } : {}),
        onAttempt: () => {
          outcome.attempts = (outcome.attempts ?? 0) + 1;
        },
        ...(capture === undefined ? {} : { capture }),
        onBodyError: (error) => {
          const code = isGatewayError(error) ? error.code : 'UPSTREAM_UNAVAILABLE';
          outcome.errorCode = code;
          settleFill?.({ stored: false, reason: 'failed' });
          request.log.warn(
            { routeId: outcome.routeId, errorCode: code, err: error },
            'response aborted mid-stream',
          );
        },
      });

      return await reply
        .code(result.statusCode)
        .headers(result.headers)
        .headers(rateHeaders)
        .header('x-request-id', request.id)
        .send(result.body);
    } catch (error) {
      // A leader that never got a response ends its fill now; waiters hand off (ADR-0050).
      settleFill?.({
        stored: false,
        reason: error instanceof ClientAbortedError ? 'aborted' : 'failed',
      });
      if (error instanceof ClientAbortedError) {
        outcome.errorCode = 'CLIENT_ABORTED';
        return reply;
      }
      const gatewayError = isGatewayError(error)
        ? error
        : new GatewayError('INTERNAL_ERROR', { cause: error });
      outcome.errorCode = gatewayError.code;
      if (gatewayError instanceof AuthenticationError) outcome.authFailure = gatewayError.reason;
      // CIRCUIT_OPEN is an expected rejection: no upstream was called (ADR-0033).
      // Gateway-side 503s are logged once per state change elsewhere, not per request.
      const upstreamFailed =
        gatewayError.status >= 502 &&
        gatewayError.code !== 'CIRCUIT_OPEN' &&
        gatewayError.code !== 'RATE_LIMITER_UNAVAILABLE';
      if (gatewayError.code === 'INTERNAL_ERROR' || upstreamFailed) {
        request.log.warn(
          {
            routeId: outcome.routeId,
            err: gatewayError.cause ?? gatewayError,
          },
          'upstream request failed',
        );
      }
      return sendError(reply, gatewayError, request.id);
    }
  };

  app.all('/', handle);
  app.all('/*', handle);
  app.setNotFoundHandler(handle);

  /** Records a request in the metrics and the stats window exactly once (completion or abort). */
  const recordCompletion = (
    request: FastifyRequest,
    reply: FastifyReply,
    code: string | undefined,
  ): void => {
    const outcome = outcomes.get(request);
    if (outcome?.metricsRecorded === true) return;
    if (outcome !== undefined) outcome.metricsRecorded = true;
    const routeId = outcome?.routeId;
    const serverSpan = outcome?.span;
    if (serverSpan !== undefined) {
      if (routeId !== undefined) serverSpan.setAttribute('pulsegate.route', routeId);
      serverSpan.setAttribute('http.request.method', request.raw.method ?? 'UNKNOWN');
      serverSpan.setAttribute(
        'http.response.status_class',
        `${String(Math.floor(reply.statusCode / 100))}xx`,
      );
      serverSpan.end(reply.statusCode >= 500 || code === 'CLIENT_ABORTED' ? 'error' : 'ok');
    }
    metrics.requestCompleted({
      routeId,
      statusCode: reply.statusCode,
      code,
      durationSeconds: reply.elapsedTime / 1000,
    });
    const retries = (outcome?.attempts ?? 1) - 1;
    metrics.retries(routeId, retries);
    if (stats === undefined) return;
    // An aborted request has no meaningful status or latency (plan §2.3): counted, nothing else.
    if (code === 'CLIENT_ABORTED') stats.recordAborted(routeId);
    else {
      stats.recordRequest({
        routeId,
        statusCode: reply.statusCode,
        code,
        latencyMs: reply.elapsedTime,
      });
    }
    stats.recordRetries(
      routeId,
      routeId === undefined ? undefined : upstreamOf.get(routeId),
      retries,
    );
  };

  // In-flight gauge; 'close' fires even when the client aborts, unlike onResponse.
  app.addHook('onRequest', (request, reply, done) => {
    const end = metrics.requestStarted();
    reply.raw.once('close', () => {
      end();
      if (!reply.raw.writableFinished) recordCompletion(request, reply, 'CLIENT_ABORTED');
    });
    done();
  });

  app.addHook('onResponse', (request, reply, done) => {
    const outcome = outcomes.get(request);
    recordCompletion(request, reply, outcome?.errorCode);
    const queryStart = (request.raw.url ?? '').indexOf('?');
    request.log.info(
      {
        routeId: outcome?.routeId,
        clientId: outcome?.clientId,
        method: request.raw.method,
        path: queryStart === -1 ? request.raw.url : request.raw.url?.slice(0, queryStart),
        statusCode: reply.statusCode,
        durationMs: Math.round(reply.elapsedTime * 100) / 100,
        errorCode: outcome?.errorCode,
        authFailure: outcome?.authFailure,
        attempts: outcome?.attempts,
        rateLimitMode: outcome?.rateLimitMode,
        cacheStatus: outcome?.cacheStatus,
        coalescedWith: outcome?.coalescedWith,
        cacheStore: outcome?.cacheStore,
        clientRequestId: outcome?.clientRequestId,
        traceId: outcome?.span?.context.traceId,
        spanId: outcome?.span?.context.spanId,
      },
      'request completed',
    );
    done();
  });

  return app;
}

interface Readiness {
  ready: boolean;
  body: Record<string, string>;
}

function buildOperationsServer(
  options: GatewayOptions,
  readiness: () => Promise<Readiness>,
  metrics: GatewayMetrics,
) {
  const app = fastify(baseOptions(options));
  // Liveness only: healthy whenever the process can answer, regardless of dependencies (ADR-0030).
  app.get('/health', () => ({ status: 'ok' }));
  // Prometheus scrape endpoint (ADR-0022, ADR-0036): bounded labels only.
  app.get('/metrics', async (_request, reply) =>
    reply.type(metrics.contentType).send(await metrics.text()),
  );
  app.get('/ready', async (_request, reply) => {
    const { ready, body } = await readiness();
    return reply.code(ready ? 200 : 503).send(body);
  });
  return app;
}

/** Startup could not complete; the process should exit non-zero (ADR-0034 review). */
export class GatewayStartupError extends Error {
  override readonly name = 'GatewayStartupError';
}

/**
 * Waits for the first Redis connection, bounded by connectTimeoutMs. If Redis isn't reachable in time,
 * startup **fails** in both policies instead of silently running on local limits (ADR-0034 review):
 * the orchestrator restarts the instance and readiness never reports a half-configured gateway.
 */
async function waitForRedis(parts: RedisLimiterParts, config: GatewayConfig): Promise<void> {
  const { redis } = parts;
  if (redis.status === 'ready') return;
  const timeoutMs = config.rateLimit.redis.connectTimeoutMs;
  const connected = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      redis.off('ready', onReady);
      resolve(false);
    }, timeoutMs);
    const onReady = () => {
      clearTimeout(timer);
      resolve(true);
    };
    redis.once('ready', onReady);
  });
  if (!connected) {
    redis.disconnect();
    throw new GatewayStartupError(
      `Redis at ${parts.target} was not reachable within ${String(timeoutMs)} ms (rateLimit.redis.connectTimeoutMs); refusing to start`,
    );
  }
}

interface RedisLimiterParts {
  redis: Redis;
  limiter: ResilientRateLimiter;
  /** host:port only (ADR-0034). */
  target: string;
  /** Present only when a route opts into token leasing (ADR-0053). */
  leasing?: LeasingLimiter;
}

/** Builds the Redis client and the failure-policy wrapper (ADR-0034). */
function buildRedisLimiter(
  config: GatewayConfig,
  redisUrl: string | undefined,
  logRef: { current?: FastifyBaseLogger },
  onLeaseEvent: (event: LeaseEvent) => void,
): RedisLimiterParts | undefined {
  const rateLimit = config.rateLimit;
  if (rateLimit.mode !== 'redis') return undefined;
  if (redisUrl === undefined || redisUrl === '') {
    throw new ConfigError([
      {
        path: 'rateLimit.mode',
        message: 'is "redis", so the REDIS_URL environment variable must be set (ADR-0034)',
      },
    ]);
  }
  // Only host:port is ever logged; error text is scrubbed of the URL and credentials.
  const { target, redact } = parseRedisUrl(redisUrl);
  const redis = new Redis(redisUrl, {
    commandTimeout: rateLimit.redis.commandTimeoutMs,
    connectTimeout: rateLimit.redis.connectTimeoutMs,
    // Fail fast while disconnected instead of queueing commands behind a dead connection.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    retryStrategy: (times) => Math.min(times * 100, 2000),
  });
  // Connection errors surface through health changes below; an unhandled 'error' event would crash.
  redis.on('error', (error: Error) => {
    logRef.current?.debug({ redis: target, err: redact(error.message) }, 'redis connection error');
  });
  const shared = new RedisTokenBucketLimiter(redis);
  // Leasing wraps the shared limiter only when some route asks for it (ADR-0053); otherwise nothing changes.
  const leasing = config.routes.some((route) => route.rateLimit.lease !== undefined)
    ? new LeasingLimiter({
        source: shared,
        fallback: shared,
        maxKeys: rateLimit.maxBuckets,
        onEvent: onLeaseEvent,
      })
    : undefined;
  const limiter = new ResilientRateLimiter({
    primary: leasing ?? shared,
    policy: rateLimit.redisFailurePolicy,
    fallback: new LocalTokenBucketLimiter({ maxBuckets: rateLimit.maxBuckets }),
    onHealthChange: (healthy, error) => {
      if (healthy) logRef.current?.info({ redis: target }, 'redis rate limiter recovered');
      else {
        logRef.current?.warn(
          {
            redis: target,
            policy: rateLimit.redisFailurePolicy,
            err: redact(error instanceof Error ? error.message : String(error)),
          },
          'redis rate limiter unavailable',
        );
      }
    },
  });
  return { redis, limiter, target, ...(leasing === undefined ? {} : { leasing }) };
}

export function createGateway(config: GatewayConfig, options: GatewayOptions = {}): Gateway {
  assertClientsForAuth(config, options.clients, 'clients file');
  // Before any connection is opened: an empty ADMIN_TOKEN counts as unset, a short one fails (ADR-0020).
  const verifier =
    options.adminToken === undefined || options.adminToken === ''
      ? undefined
      : new AdminTokenVerifier(options.adminToken);
  // Loggers exist only once the public server is built; these callbacks run later.
  const logRef: { current?: FastifyBaseLogger } = {};
  const metricsRef: { current?: GatewayMetrics } = {};
  const redisParts =
    options.limiter === undefined
      ? buildRedisLimiter(config, options.redisUrl, logRef, (event) => {
          metricsRef.current?.leaseEvent(event);
        })
      : undefined;
  const limiter =
    options.limiter ??
    redisParts?.limiter ??
    new LocalTokenBucketLimiter({ maxBuckets: config.rateLimit.maxBuckets });
  const upstreams = new UpstreamRegistry(config.upstreams, {
    ...(options.breakerClock === undefined ? {} : { now: options.breakerClock }),
    onHealthCheck: (upstreamId, targetId, healthy) => {
      metrics.upstreamTargetCheck(upstreamId, targetId, healthy);
    },
    onTargetStateChange: (upstreamId, change) => {
      metrics.targetStateChange(upstreamId, change.id, change.to);
      logRef.current?.warn(
        { upstreamId, targetId: change.id, ...change },
        'upstream target state changed',
      );
    },
  });
  // Allocated only when someone can read it (plan §2.2: bounded by the configured routes and upstreams).
  const stats =
    verifier === undefined
      ? undefined
      : new StatsWindow({
          routes: config.routes.map((route) => route.id),
          upstreams: config.upstreams.map((upstream) => upstream.id),
          ...options.statsClocks,
        });
  let ready = false;
  const cacheRef: { current?: MemoryResponseCache } = {};
  const metrics = new GatewayMetrics({
    routes: config.routes.map((route) => route.id),
    upstreams: config.upstreams.map((upstream) => upstream.id),
    targets: Object.fromEntries(
      config.upstreams.map((upstream) => [
        upstream.id,
        upstream.targets.map((target) => target.id),
      ]),
    ),
    cacheStats: () => cacheRef.current?.stats() ?? { entries: 0, bytes: 0 },
    defaultMetrics: options.processMetrics ?? true,
  });
  metricsRef.current = metrics;
  const breakers = new CircuitBreakerRegistry(config.upstreams, {
    ...(options.breakerClock === undefined ? {} : { now: options.breakerClock }),
    onTransition: (upstreamId, transition) => {
      metrics.breakerTransition(upstreamId, transition.from, transition.to);
      logRef.current?.warn({ upstreamId, ...transition }, 'circuit breaker state changed');
    },
  });
  const cacheNow = options.cacheClock ?? Date.now;
  const cache = new MemoryResponseCache({
    ...config.responseCache,
    now: cacheNow,
    onEvict: (reason) => {
      metrics.cacheEviction(reason);
    },
  });
  cacheRef.current = cache;
  const fills = new InflightFills(config.responseCache.coalesce);
  // Tracing is off unless enabled in config, by OTEL_EXPORTER_OTLP_ENDPOINT, or by a test exporter (ADR-0054).
  // Without an endpoint, enabled tracing still propagates context and logs trace IDs; nothing is exported.
  const traceEndpoint = options.otlpEndpoint ?? config.tracing.endpoint;
  const tracer =
    config.tracing.enabled || traceEndpoint !== undefined || options.spanExporter !== undefined
      ? new Tracer({
          exporter:
            options.spanExporter ??
            (traceEndpoint === undefined
              ? { export: () => Promise.resolve() }
              : new OtlpHttpExporter(traceEndpoint, config.tracing.serviceName)),
          sampleRatio: config.tracing.sampleRatio,
        })
      : undefined;
  const publicServer = buildPublicServer(
    config,
    options,
    upstreams,
    limiter,
    breakers,
    cache,
    fills,
    cacheNow,
    metrics,
    stats,
    tracer,
  );
  logRef.current = publicServer.log;

  let lastLruEvictions = 0;
  // Local buckets: the limiter itself, or the fail-open fallback behind Redis (ADR-0032, ADR-0034).
  const localBuckets =
    limiter instanceof LocalTokenBucketLimiter
      ? limiter
      : limiter instanceof ResilientRateLimiter
        ? limiter.fallback
        : undefined;
  // Periodic maintenance: expired cache entries, full local buckets (ADR-0032, ADR-0036).
  // Leases that expired with tokens left are returned promptly, not once a minute (ADR-0053).
  const leaseSweeper =
    redisParts?.leasing === undefined
      ? undefined
      : setInterval(() => {
          void redisParts.leasing?.sweep();
        }, LEASE_SWEEP_INTERVAL_MS).unref();
  const sweeper = setInterval(() => {
    cache.sweep();
    if (localBuckets === undefined) return;
    localBuckets.sweep();
    const { evictedLru, buckets, maxBuckets } = localBuckets.stats();
    if (evictedLru > lastLruEvictions) {
      publicServer.log.warn(
        { evicted: evictedLru - lastLruEvictions, buckets, maxBuckets },
        'rate-limit bucket cap reached; least-recently-used buckets were evicted',
      );
      lastLruEvictions = evictedLru;
    }
  }, options.sweepIntervalMs ?? SWEEP_INTERVAL_MS).unref();
  // Readiness (ADR-0030, ADR-0034 review): actively ping Redis on each probe (bounded by commandTimeoutMs,
  // one ping in flight at a time), so a drained instance notices recovery without traffic.
  const pingRedis = singleFlight(async () => {
    if (redisParts === undefined) return true;
    try {
      await redisParts.redis.ping();
      return true;
    } catch {
      return false;
    }
  });
  const readiness = async (): Promise<Readiness> => {
    if (!ready) return { ready: false, body: { status: 'not_ready' } };
    if (redisParts === undefined || config.rateLimit.mode !== 'redis') {
      return { ready: true, body: { status: 'ready' } };
    }
    if (await pingRedis()) return { ready: true, body: { status: 'ready', redis: 'up' } };
    // Fail-closed can't serve without Redis; fail-open keeps serving with degraded local limits.
    return config.rateLimit.redisFailurePolicy === 'closed'
      ? { ready: false, body: { status: 'not_ready', redis: 'unavailable' } }
      : { ready: true, body: { status: 'ready', redis: 'unavailable', rateLimit: 'degraded' } };
  };
  const operations = buildOperationsServer(options, readiness, metrics);
  const ui =
    options.adminUiDir === undefined || options.adminUiDir === ''
      ? undefined
      : new StaticUi(options.adminUiDir);
  const admin =
    verifier === undefined || stats === undefined
      ? undefined
      : buildAdminServer({
          config,
          stats,
          breakers,
          upstreams,
          cacheStats: () => cache.stats(),
          rateLimitBackend: (): RateLimitBackend => {
            if (redisParts === undefined) {
              return { kind: 'local', healthy: true, target: null, degraded: false };
            }
            const healthy = redisParts.limiter.healthy;
            return {
              kind: 'redis',
              healthy,
              target: redisParts.target,
              degraded: !healthy && config.rateLimit.redisFailurePolicy === 'open',
            };
          },
          verifier,
          clients: options.clients,
          ready: () => ready,
          tracingEnabled: tracer !== undefined,
          fastifyOptions: baseOptions(options),
          ...(ui === undefined ? {} : { ui }),
        });
  let closing: Promise<ShutdownResult> | undefined;

  async function shutdown(): Promise<ShutdownResult> {
    ready = false;
    clearInterval(sweeper);
    if (leaseSweeper !== undefined) clearInterval(leaseSweeper);
    // An object, not a let: the flag is set inside the timer callback.
    const state = { forced: false };
    const deadline = setTimeout(() => {
      state.forced = true;
      publicServer.log.warn(
        { shutdownTimeoutMs: config.server.shutdownTimeoutMs },
        'drain deadline reached; closing remaining connections',
      );
      // Closing client sockets aborts their upstream calls through the client signal.
      publicServer.server.closeAllConnections();
    }, config.server.shutdownTimeoutMs);
    try {
      await publicServer.close();
    } finally {
      clearTimeout(deadline);
    }
    await (state.forced ? upstreams.destroy() : upstreams.close());
    await operations.close();
    await admin?.app.close();
    await tracer?.shutdown(); // flush spans still queued
    if (redisParts !== undefined) {
      await redisParts.leasing?.close(); // hand back held tokens while the connection is still up
      await redisParts.redis.quit().catch(() => {
        redisParts.redis.disconnect();
      });
    }
    return { forced: state.forced };
  }

  return {
    public: publicServer,
    operations,
    metrics,
    tracer,
    coalescing: { stats: () => fills.stats() },
    admin: admin?.app,
    adminRoutes: admin?.routes ?? [],
    stats,
    async start() {
      if (redisParts !== undefined) await waitForRedis(redisParts, config);
      await operations.listen({ host: config.operations.host, port: config.operations.port });
      if (admin === undefined) {
        publicServer.log.info('admin listener disabled: ADMIN_TOKEN is not set (ADR-0020)');
      } else {
        if (ui === undefined) {
          publicServer.log.info(
            'admin UI not served: PULSEGATE_ADMIN_UI_DIR is not set (ADR-0037)',
          );
        } else if (!(await ui.check())) {
          throw new GatewayStartupError(
            'PULSEGATE_ADMIN_UI_DIR has no index.html; build the dashboard or unset the variable (ADR-0037)',
          );
        }
        await admin.app.listen({ host: config.admin.host, port: config.admin.port });
      }
      await publicServer.listen({ host: config.server.host, port: config.server.port });
      upstreams.startHealthChecks();
      ready = true;
    },
    startHealthChecks() {
      upstreams.startHealthChecks();
    },
    close() {
      closing ??= shutdown();
      return closing;
    },
  };
}
