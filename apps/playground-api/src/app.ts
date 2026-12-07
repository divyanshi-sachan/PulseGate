import {
  buildRequests,
  scenarioSchema,
  SessionError,
  type Clock,
  type PlaygroundPool,
  type Session,
} from '@pulsegate/playground-core';
import fastify, {
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import { AddressHasher, WindowQuota } from './quota.ts';
import type { StaticFiles } from './static-files.ts';

export const LIFETIME_MS = 15 * 60_000;
export const IDLE_MS = 5 * 60_000;
const COOKIE = 'pg_demo';

export interface PlaygroundApiOptions {
  pool: PlaygroundPool;
  clock: Clock;
  logger?: FastifyServerOptions['logger'];
  /** Set the cookie's Secure attribute (default true; false only for local HTTP). */
  secureCookie?: boolean;
  /** Proxy addresses whose X-Forwarded-For is believed. */
  trustProxy?: string[];
  /** Kill switch: refuse new sessions and runs. */
  disabled?: () => boolean;
  static?: StaticFiles;
}

interface Live {
  session: Session;
  createdAt: number;
  usedAt: number;
  inFlight: number;
}

type ErrorCode =
  | 'DEMO_AT_CAPACITY'
  | 'DEMO_RESTARTING'
  | 'DEMO_UNAVAILABLE'
  | 'SESSION_EXPIRED'
  | 'BAD_SCENARIO'
  | 'BAD_REQUEST'
  | 'QUOTA_EXCEEDED'
  | 'NOT_FOUND'
  | 'INTERNAL_ERROR';

function fail(reply: FastifyReply, status: number, code: ErrorCode, retryAfterSeconds?: number) {
  if (retryAfterSeconds !== undefined) void reply.header('retry-after', String(retryAfterSeconds));
  return reply
    .code(status)
    .send({ code, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) });
}

const cookieOf = (request: FastifyRequest) =>
  new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(request.headers.cookie ?? '')?.[1];

/**
 * The playground backend (LIVE_DEMO_ARCHITECTURE.md sections 4c, 6, 10; ADR-0059). Browsers send a scenario name and
 * bounded numbers; everything sent to the sandbox is built by the core. No client address is stored or logged.
 */
export function createPlaygroundApi(options: PlaygroundApiOptions) {
  const { pool, clock } = options;
  const app = fastify({
    logger: options.logger ?? false,
    // Fastify's own request log would record client addresses.
    disableRequestLogging: true,
    bodyLimit: 1024,
    trustProxy: options.trustProxy ?? false,
  });
  const sessions = new Map<string, Live>();
  const hasher = new AddressHasher(clock.now);
  const perAddress = new WindowQuota(5, 60 * 60_000, clock.now);
  const perSession = new WindowQuota(60, 60_000, clock.now);
  const global = new WindowQuota(150, 1000, clock.now);

  const end = (id: string) => {
    sessions.delete(id);
    void pool.release(id);
  };
  const expired = (live: Live) =>
    clock.now() - live.createdAt >= LIFETIME_MS || clock.now() - live.usedAt >= IDLE_MS;
  const sweep = () => {
    for (const [id, live] of sessions) if (expired(live) && live.inFlight === 0) end(id);
    perAddress.sweep();
    perSession.sweep();
  };
  const liveSession = (request: FastifyRequest): Live | undefined => {
    const id = cookieOf(request);
    const live = id === undefined ? undefined : sessions.get(id);
    if (live === undefined || id === undefined) return undefined;
    if (expired(live)) {
      end(id);
      return undefined;
    }
    live.usedAt = clock.now();
    return live;
  };
  const cookie = (value: string, maxAge: number) =>
    `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=${String(maxAge)}` +
    (options.secureCookie === false ? '' : '; Secure');

  app.addHook('onSend', (request, reply, payload, done) => {
    if (request.url.startsWith('/api/')) {
      void reply.headers({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    }
    done(null, payload);
  });
  app.setNotFoundHandler(async (request, reply) => {
    const file = request.method === 'GET' ? options.static?.get(request.url) : undefined;
    if (file === undefined) return fail(reply, 404, 'NOT_FOUND');
    return reply.headers(file.headers).send(file.body);
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof SessionError) {
      if (error.code === 'BAD_SCENARIO') return fail(reply, 400, error.code);
      if (error.code === 'DEMO_RESTARTING') return fail(reply, 503, error.code, 30);
      return fail(reply, 401, error.code);
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status < 500) return fail(reply, status, 'BAD_REQUEST');
    request.log.warn({ error: (error as Error).name }, 'playground request failed');
    return fail(reply, 502, 'INTERNAL_ERROR');
  });

  app.get('/api/pool', () => pool.publicState());

  app.post('/api/session', async (request, reply) => {
    if (options.disabled?.() === true) return fail(reply, 503, 'DEMO_UNAVAILABLE', 300);
    sweep();
    if (!perAddress.take(hasher.hash(request.ip))) {
      return fail(reply, 429, 'QUOTA_EXCEEDED', 3600);
    }
    const previous = cookieOf(request);
    if (previous !== undefined && sessions.has(previous)) end(previous);
    const result = await pool.createSession();
    if (!result.ok) return fail(reply, result.status, result.code, result.retryAfterSeconds);
    const { session } = result;
    const now = clock.now();
    sessions.set(session.id, { session, createdAt: now, usedAt: now, inFlight: 0 });
    void reply.header('set-cookie', cookie(session.id, LIFETIME_MS / 1000));
    const { id, pathPrefix, routes, upstreams } = session.manifest;
    return reply.code(201).send({
      set: { id, pathPrefix, routes, upstreams },
      expiresInSeconds: LIFETIME_MS / 1000,
    });
  });

  app.delete('/api/session', (request, reply) => {
    const id = cookieOf(request);
    if (id !== undefined && sessions.has(id)) end(id);
    return reply.header('set-cookie', cookie('', 0)).code(204).send();
  });

  app.post('/api/session/run', async (request, reply) => {
    if (options.disabled?.() === true) return fail(reply, 503, 'DEMO_UNAVAILABLE', 300);
    const live = liveSession(request);
    if (live === undefined) return fail(reply, 401, 'SESSION_EXPIRED');
    const scenario = scenarioSchema.safeParse(request.body);
    if (!scenario.success) return fail(reply, 400, 'BAD_SCENARIO');
    const cost = buildRequests(live.session.manifest, scenario.data, 'cost').requests.length;
    if (live.inFlight >= 3) return fail(reply, 429, 'QUOTA_EXCEEDED', 1);
    if (!perSession.take(live.session.id, cost)) return fail(reply, 429, 'QUOTA_EXCEEDED', 60);
    if (!global.take('all', cost)) return fail(reply, 429, 'QUOTA_EXCEEDED', 1);
    live.inFlight++;
    try {
      return { results: await live.session.run(scenario.data) };
    } finally {
      live.inFlight--;
    }
  });

  app.get('/api/session/view', async (request, reply) => {
    const live = liveSession(request);
    if (live === undefined) return fail(reply, 401, 'SESSION_EXPIRED');
    const [view, upstreams] = await Promise.all([live.session.view(), live.session.upstreams()]);
    return { generatedAt: Date.now(), samples: view.samples, upstreams };
  });

  return {
    app,
    sweep,
    /** Planned restart: stop leasing, end every session, wait for nothing else (cleanup is moot after a restart). */
    drain(): void {
      pool.drain();
      for (const id of [...sessions.keys()]) end(id);
    },
    sessionCount: () => sessions.size,
  };
}
