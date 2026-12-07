/* eslint-disable @typescript-eslint/no-non-null-assertion -- test fixtures: a missing span/header should fail loudly */
import { afterEach, describe, expect, it } from 'vitest';
import {
  ALLOWED_ATTRIBUTES,
  InMemoryExporter,
  parseTraceparent,
  type FinishedSpan,
} from '../src/tracing/index.ts';
import {
  captureLogs,
  configFor,
  send,
  startGateway,
  startUpstream,
  type MockUpstream,
  type RouteDef,
  type RunningGateway,
} from './harness.ts';

/**
 * Distributed tracing (ADR-0054): the span tree, what the upstream receives, log fields, and that nothing happens when
 * tracing is off.
 */
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const PARENT = '00f067aa0ba902b7';

async function setup(
  opts: {
    route?: RouteDef;
    tracing?: boolean;
    server?: Record<string, unknown>;
    failFirst?: number;
  } = {},
) {
  let calls = 0;
  const upstream: MockUpstream = await startUpstream((_req, res) => {
    calls++;
    res.statusCode = calls <= (opts.failFirst ?? 0) ? 503 : 200;
    res.setHeader('cache-control', 'public, max-age=60');
    res.end('ok');
  });
  cleanups.push(() => upstream.close());
  const exporter = new InMemoryExporter();
  const logs = captureLogs();
  const gw: RunningGateway = await startGateway(
    configFor(upstream.url, [{ auth: { required: false }, ...opts.route }], {
      server: { ...opts.server },
    }),
    { ...logs.options, ...(opts.tracing === false ? {} : { spanExporter: exporter }) },
  );
  cleanups.push(() => gw.close());
  const spans = async (): Promise<FinishedSpan[]> => {
    await gw.gateway.tracer?.flush();
    return exporter.spans;
  };
  return { gw, upstream, spans, logs };
}

const get = (gw: RunningGateway, headers: Record<string, string> = {}, path = '/api/orders/item') =>
  send(gw.port, { path, headers });
const named = (spans: FinishedSpan[], name: string) => spans.filter((s) => s.name === name);

describe('span tree and propagation (ADR-0054)', () => {
  it('a cache miss then a hit: server → rate_limit, cache, attempt; the upstream gets the attempt span as parent', async () => {
    const { gw, upstream, spans } = await setup({
      route: { cache: { enabled: true, ttlSeconds: 60, scope: 'shared' } },
    });
    const miss = await get(gw);
    const hit = await get(gw);
    expect(miss.headers['x-cache']).toBe('MISS');
    expect(hit.headers['x-cache']).toBe('HIT');

    const all = await spans();
    expect(named(all, 'gateway.request')).toHaveLength(2);
    expect(named(all, 'gateway.upstream.attempt')).toHaveLength(1); // the hit never reached the upstream
    expect(named(all, 'gateway.cache').map((s) => s.attributes['cache.result'])).toEqual([
      'miss',
      'hit',
    ]);

    const missTrace = parseTraceparent(miss.headers['traceparent'])!;
    const server = all.find((s) => s.context.spanId === missTrace.spanId)!;
    expect(server.name).toBe('gateway.request');
    expect(server.kind).toBe('server');
    expect(server.parentSpanId).toBeUndefined(); // a new trace
    const children = all.filter((s) => s.parentSpanId === server.context.spanId);
    expect(children.map((s) => s.name).sort()).toEqual([
      'gateway.cache',
      'gateway.rate_limit',
      'gateway.upstream.attempt',
    ]);
    const attempt = children.find((s) => s.name === 'gateway.upstream.attempt')!;
    expect(attempt.kind).toBe('client');
    expect(attempt.attributes).toMatchObject({ 'pulsegate.attempt': 1, 'pulsegate.target': 't0' });

    // The upstream saw the SAME trace and the attempt span (not the server span) as the parent.
    const received = parseTraceparent(upstream.requests[0]?.headers['traceparent']);
    expect(received).toEqual({
      traceId: server.context.traceId,
      spanId: attempt.context.spanId,
      sampled: true,
    });
    expect(received?.spanId).not.toBe(server.context.spanId);
    // Two requests are two traces.
    expect(parseTraceparent(hit.headers['traceparent'])?.traceId).not.toBe(missTrace.traceId);
  });

  it('continues an inbound trace: the server span is its child, the upstream gets the attempt span, tracestate passes through', async () => {
    const { gw, upstream, spans } = await setup();
    const response = await get(gw, {
      traceparent: `00-${TRACE}-${PARENT}-01`,
      tracestate: 'vendor=abc',
    });
    const all = await spans();
    const server = named(all, 'gateway.request')[0]!;
    expect(server.context.traceId).toBe(TRACE);
    expect(server.parentSpanId).toBe(PARENT);
    expect(parseTraceparent(response.headers['traceparent'])?.traceId).toBe(TRACE);
    const received = upstream.requests[0]!.headers;
    const attempt = named(all, 'gateway.upstream.attempt')[0]!;
    expect(parseTraceparent(received['traceparent'])?.spanId).toBe(attempt.context.spanId);
    expect(received['traceparent']).not.toContain(PARENT);
    expect(received['tracestate']).toBe('vendor=abc');
  });

  it('ignores an invalid inbound traceparent and starts a new trace; drops an oversized tracestate', async () => {
    const { gw, upstream, spans } = await setup();
    await get(gw, {
      traceparent: `00-${'0'.repeat(32)}-${PARENT}-01`,
      tracestate: `a=${'x'.repeat(600)}`,
    });
    const server = named(await spans(), 'gateway.request')[0]!;
    expect(server.parentSpanId).toBeUndefined();
    expect(server.context.traceId).not.toBe('0'.repeat(32));
    expect(upstream.requests[0]!.headers['tracestate']).toBeUndefined();
  });

  it('retry then success: two sibling attempt spans with different span ids, both reaching the upstream', async () => {
    const { gw, upstream, spans } = await setup({
      failFirst: 1,
      route: { retries: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 2 } },
    });
    expect((await get(gw)).status).toBe(200);
    const all = await spans();
    const attempts = named(all, 'gateway.upstream.attempt');
    expect(attempts.map((s) => s.attributes['pulsegate.attempt']).sort()).toEqual([1, 2]);
    const server = named(all, 'gateway.request')[0]!;
    expect(attempts.every((s) => s.parentSpanId === server.context.spanId)).toBe(true);
    expect(attempts.map((s) => s.status).sort()).toEqual(['error', 'ok']); // the 503 attempt is an error
    const seen = upstream.requests.map((r) => parseTraceparent(r.headers['traceparent'])?.spanId);
    expect(new Set(seen).size).toBe(2);
    expect(new Set(seen)).toEqual(new Set(attempts.map((s) => s.context.spanId)));
  });

  it('a rate-limit rejection: request and rate_limit spans, no attempt, and the upstream is never called', async () => {
    const { gw, upstream, spans } = await setup({
      route: { rateLimit: { capacity: 1, refillRatePerSecond: 0.001 } },
    });
    await get(gw);
    const limited = await get(gw);
    expect(limited.status).toBe(429);
    expect(limited.headers['traceparent']).toBeDefined(); // error responses carry the trace too
    const all = await spans();
    expect(named(all, 'gateway.rate_limit').map((s) => s.attributes['rate_limit.allowed'])).toEqual(
      [true, false],
    );
    expect(named(all, 'gateway.upstream.attempt')).toHaveLength(1);
    expect(upstream.requests).toHaveLength(1);
    expect(
      named(all, 'gateway.request').map((s) => s.attributes['http.response.status_class']),
    ).toEqual(['2xx', '4xx']);
  });

  it('records no URLs, query strings or key material in any attribute', async () => {
    const { gw, spans } = await setup();
    await send(gw.port, {
      path: '/api/orders/item?token=supersecret',
      headers: { 'x-api-key': 'pg_live_secretkey', authorization: 'Bearer sekrit' },
    });
    const all = await spans();
    for (const span of all) {
      for (const [key, value] of Object.entries(span.attributes)) {
        expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
        expect(String(value)).not.toMatch(/supersecret|secretkey|sekrit|\/api\/orders|\?/);
      }
    }
  });

  it('logs the trace and span id of the request, matching the response header', async () => {
    const { gw, logs } = await setup();
    const response = await get(gw);
    const context = parseTraceparent(response.headers['traceparent'])!;
    const line = logs.lines().find((l) => l['msg'] === 'request completed')!;
    expect(line['traceId']).toBe(context.traceId);
    expect(line['spanId']).toBe(context.spanId);
  });
});

describe('tracing off (the default)', () => {
  it('adds no traceparent, creates no tracer, logs no trace ids; a client’s header passes through untouched', async () => {
    const { gw, upstream, logs } = await setup({ tracing: false });
    expect(gw.gateway.tracer).toBeUndefined();
    const response = await get(gw, { traceparent: `00-${TRACE}-${PARENT}-01` });
    expect(response.headers['traceparent']).toBeUndefined();
    expect(upstream.requests[0]!.headers['traceparent']).toBe(`00-${TRACE}-${PARENT}-01`);
    const line = logs.lines().find((l) => l['msg'] === 'request completed')!;
    expect(line['traceId']).toBeUndefined();
    await get(gw);
    expect(upstream.requests[1]!.headers['traceparent']).toBeUndefined();
  });
});

describe('request IDs (D4, ADR-0054)', () => {
  it('by default a client X-Request-ID is not adopted, but logged as clientRequestId', async () => {
    const { gw, logs } = await setup({ tracing: false });
    const response = await get(gw, { 'x-request-id': 'client-id-12345' });
    expect(response.headers['x-request-id']).toMatch(/^req_/);
    const line = logs.lines().find((l) => l['msg'] === 'request completed')!;
    expect(line['clientRequestId']).toBe('client-id-12345');
    expect(line['requestId']).toBe(response.headers['x-request-id']);
  });

  it('with server.acceptRequestId a matching ID is adopted; others are replaced and logged', async () => {
    const { gw, upstream, logs } = await setup({
      tracing: false,
      server: { acceptRequestId: true },
    });
    const ok = await get(gw, { 'x-request-id': 'client-id-12345' });
    expect(ok.headers['x-request-id']).toBe('client-id-12345');
    expect(upstream.requests[0]!.headers['x-request-id']).toBe('client-id-12345');
    for (const bad of ['short', 'has space in it!', 'x'.repeat(65)]) {
      const response = await get(gw, { 'x-request-id': bad });
      expect(response.headers['x-request-id']).toMatch(/^req_/);
    }
    const adopted = logs.lines().filter((l) => l['clientRequestId'] !== undefined);
    expect(adopted).toHaveLength(3); // only the three rejected ones carry clientRequestId
  });
});
