import { startTestRedis, TcpProxy } from '@pulsegate/testing';
import { Redis } from 'ioredis';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createGateway, type Gateway } from '../src/index.ts';
import {
  captureLogs,
  configFor,
  freePort,
  jsonBody,
  send,
  startUpstream,
  type MockUpstream,
  type RawResponse,
} from './harness.ts';

/**
 * Token leasing with a real Redis (ADR-0053): the shared budget is never exceeded across instances, Redis sees far
 * fewer commands, held tokens are handed back on shutdown, and an outage is invisible until the held tokens run out.
 */
const PASSWORD = 's3cret-redis-pw';
const redis = await startTestRedis({ password: PASSWORD });
const admin = redis === undefined ? undefined : new Redis(redis.url);
afterAll(async () => {
  admin?.disconnect();
  await redis?.stop();
}, 30_000);

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

let upstream: MockUpstream | undefined;
async function sharedUpstream(): Promise<MockUpstream> {
  if (upstream === undefined) {
    upstream = await startUpstream();
    const started = upstream;
    afterAll(() => started.close());
  }
  return upstream;
}

let routeSeq = 0;
const nextRouteId = () => `lease-route-${String(++routeSeq)}`;

interface Started {
  gateway: Gateway;
  port: number;
  routeId: string;
}

async function start(
  redisUrl: string,
  rateLimit: Record<string, unknown>,
  options: { policy?: 'open' | 'closed'; routeId?: string } = {},
): Promise<Started> {
  const base = await sharedUpstream();
  const routeId = options.routeId ?? nextRouteId();
  const [port, opsPort] = [await freePort(), await freePort()];
  const config = configFor(base.url, [{ id: routeId, auth: { required: false }, rateLimit }], {
    server: { host: '127.0.0.1', port },
    operations: { port: opsPort },
    rateLimit: {
      mode: 'redis',
      redisFailurePolicy: options.policy ?? 'closed',
      redis: { commandTimeoutMs: 100 },
    },
  });
  const gateway = createGateway(config, { ...captureLogs().options, redisUrl });
  cleanups.push(() => gateway.close());
  await gateway.start();
  return { gateway, port, routeId };
}

function redisUrl(): string {
  if (redis === undefined) throw new Error('unreachable: suite is skipped without Redis');
  return redis.url;
}

const get = (port: number) => send(port, { path: '/api/orders' });
const code = (response: RawResponse) =>
  (jsonBody(response) as { error: { code: string } }).error.code;

/** EVAL/EVALSHA calls the server has executed so far. */
async function scriptCalls(): Promise<number> {
  const info = await admin?.info('commandstats');
  const calls = (name: string) =>
    Number(new RegExp(`cmdstat_${name}:calls=(\\d+)`).exec(info ?? '')?.[1] ?? 0);
  return calls('evalsha') + calls('eval');
}

describe.skipIf(redis === undefined)('token leasing (ADR-0053)', () => {
  it('two instances never admit more than the shared bucket holds, and lose at most their leases', async () => {
    const routeId = nextRouteId();
    const rateLimit = {
      capacity: 100,
      refillRatePerSecond: 0.001,
      lease: { size: 5, ttlMs: 2000 },
    };
    const [a, b] = [
      await start(redisUrl(), rateLimit, { routeId }),
      await start(redisUrl(), rateLimit, { routeId }),
    ];
    // In waves: 400 sockets opened at once can overflow the listen backlog and reset connections.
    const responses: RawResponse[] = [];
    for (let wave = 0; wave < 8; wave++) {
      responses.push(
        ...(await Promise.all(
          Array.from({ length: 50 }, (_, i) => get(i % 2 === 0 ? a.port : b.port)),
        )),
      );
    }
    const accepted = responses.filter((r) => r.status === 200).length;
    const limited = responses.filter((r) => r.status === 429).length;
    expect(accepted + limited).toBe(400);
    expect(accepted, 'never above the exact bucket').toBeLessThanOrEqual(100);
    // At most `size` tokens can sit unused in each instance's last lease.
    expect(accepted).toBeGreaterThanOrEqual(100 - 2 * 5);
  });

  it('cuts the Redis script calls by about the lease size, and an unleased route is unchanged', async () => {
    const leasedStart = await scriptCalls();
    const leased = await start(redisUrl(), {
      capacity: 1000,
      refillRatePerSecond: 1000,
      lease: { size: 10, ttlMs: 5000 },
    });
    for (let i = 0; i < 100; i++) expect((await get(leased.port)).status).toBe(200);
    const leasedCalls = (await scriptCalls()) - leasedStart;

    const plainStart = await scriptCalls();
    const plain = await start(redisUrl(), { capacity: 1000, refillRatePerSecond: 1000 });
    for (let i = 0; i < 100; i++) expect((await get(plain.port)).status).toBe(200);
    const plainCalls = (await scriptCalls()) - plainStart;

    expect(plainCalls, 'one script call per request without leases').toBeGreaterThanOrEqual(100);
    expect(plainCalls).toBeLessThanOrEqual(102);
    // 100 requests / 10 per lease = 10 fetches (plus at most a script load).
    expect(leasedCalls).toBeGreaterThanOrEqual(10);
    expect(leasedCalls).toBeLessThanOrEqual(13);

    const text = await plain.gateway.metrics.text();
    expect(text).not.toMatch(/pulsegate_rate_limit_lease_events_total\{/);
    const leasedText = await leased.gateway.metrics.text();
    expect(leasedText).toMatch(
      /pulsegate_rate_limit_lease_events_total\{event="served_local"\} 100/,
    );
    expect(leasedText).toMatch(/pulsegate_rate_limit_lease_events_total\{event="fetched"\} 10/);
  });

  it('hands the held tokens back to the shared bucket on shutdown', async () => {
    const started = await start(redisUrl(), {
      capacity: 100,
      refillRatePerSecond: 0.001,
      lease: { size: 50, ttlMs: 10_000 },
    });
    expect((await get(started.port)).status).toBe(200); // takes 50, uses 1
    const key = (await admin?.keys(`pulsegate:rl:v1:{${started.routeId}:*`))?.[0];
    expect(key).toBeDefined();
    expect(Number(await admin?.hget(key ?? '', 'tokens'))).toBeCloseTo(50, 1);
    await started.gateway.close();
    expect(Number(await admin?.hget(key ?? '', 'tokens'))).toBeCloseTo(99, 1);
  });

  it('keeps serving from held tokens during a Redis outage, then applies the failure policy (T6)', async () => {
    if (redis === undefined) throw new Error('unreachable');
    const proxy = await TcpProxy.start(redis.host, redis.port);
    cleanups.push(() => proxy.close());
    const started = await start(
      `redis://:${PASSWORD}@127.0.0.1:${String(proxy.port)}`,
      { capacity: 100, refillRatePerSecond: 0.001, lease: { size: 5, ttlMs: 10_000 } },
      { policy: 'closed' },
    );
    expect((await get(started.port)).status).toBe(200); // fetches 5, uses 1
    proxy.cut();
    for (let i = 0; i < 4; i++) {
      expect((await get(started.port)).status, 'served from the lease').toBe(200);
    }
    const failed = await get(started.port);
    expect(failed.status).toBe(503);
    expect(code(failed)).toBe('RATE_LIMITER_UNAVAILABLE');
  });
});
